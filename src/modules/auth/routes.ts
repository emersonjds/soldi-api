import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { ignoreBody, signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { accessOf } from "../../shared/features/features.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import { AppError, logCause, toAppError, trim } from "../../shared/http/problem.ts";
import {
  clientIp,
  EMAIL_VERIFY_CONFIRM_IP,
  EMAIL_VERIFY_EMAIL,
  emailVerifyKeys,
  type Limiter,
  PASSWORD_CHANGE_USER,
  PASSWORD_RESET_CONFIRM_IP,
  PASSWORD_RESET_EMAIL,
  PASSWORD_RESET_EMAIL_IP,
  PASSWORD_RESET_IP,
  SIGN_IN_EMAIL,
  SIGN_IN_EMAIL_IP,
  SIGN_IN_IP,
  signUpKeys,
} from "../../shared/limits/limits.ts";
import { type Mailer, track } from "../../shared/mail/mail.ts";
import { reportError } from "../../shared/observability/observability.ts";
import { deviceCookie, deviceToken, expiredSessionCookie, isHttps, MAX_EMAIL_BYTES, sessionCookie } from "./domain.ts";
import {
  type Account,
  accepted,
  changePasswordBody,
  confirmEmailVerificationBody,
  confirmPasswordResetBody,
  deleteAccountBody,
  noContent,
  requestPasswordResetBody,
  signInBody,
  signUpBody,
  updateMeBody,
  userResponse,
} from "./schemas.ts";
import {
  changePassword,
  confirmEmailVerification,
  confirmPasswordReset,
  deleteAccount,
  deviceIsTrusted,
  mailWelcome,
  markTourSeen,
  me,
  requestEmailVerification,
  requestPasswordReset,
  signIn,
  signOut,
  signOutEverywhere,
  signUp,
  trustDevice,
  unverifiedEmail,
  updateMe,
} from "./service.ts";

type AuthOptions = {
  db: Database;
  limiter: Limiter;
  mailer: Mailer;
  publicUrl: string;
  ownerId: string | undefined;
};

/** A detached task's failure: the cause at WARN, the fixed text at ERROR and to Sentry, never the address. */
const reportFailure = (request: FastifyRequest, message: string) => (error: unknown) => {
  reportError(request, `${message} error=${logCause(request.log, toAppError(error))}`);
};

export const authRoutes: FastifyPluginAsyncZod<AuthOptions> = async (
  app,
  { db, limiter, mailer, publicUrl, ownerId },
) => {
  const onRequest = signedIn(db, limiter);
  const withAccess = async (account: Account) => ({ ...account, ...(await accessOf(db, ownerId, account.id)) });

  app.post(
    "/api/auth/sign-up",
    {
      schema: {
        body: signUpBody,
        response: { 201: userResponse, 409: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      limiter.check(signUpKeys(clientIp(request.headers, request.ip)));
      // Read first: a failure after the sign-up would answer 500 for an account that exists.
      const access = await accessOf(db, undefined, "");
      const { user, session, verificationToken } = await signUp(db, request.body);
      const task = mailWelcome(limiter, mailer, publicUrl, request.log, user.email, verificationToken).catch(
        reportFailure(request, "welcome email failed"),
      );
      track(mailer, task);
      return reply
        .code(201)
        .header("set-cookie", sessionCookie(session, isHttps(request.headers)))
        .send({ ...user, ...access });
    },
  );

  app.post(
    "/api/auth/sign-in",
    {
      schema: {
        body: signInBody,
        response: { 200: userResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      const trimmed = trim(request.body.email);
      if (Buffer.byteLength(trimmed) > MAX_EMAIL_BYTES) throw AppError.invalid("email", "must be an email address");
      const email = trimmed.toLowerCase();
      const ip = clientIp(request.headers, request.ip);
      limiter.check([
        [SIGN_IN_IP, ip],
        [SIGN_IN_EMAIL_IP, ip === undefined ? undefined : `${ip} ${email}`],
      ]);
      const device = deviceToken(request.headers);
      const trusted = device !== undefined && (await deviceIsTrusted(db, email, device));
      if (!trusted) limiter.check([[SIGN_IN_EMAIL, email]]);
      const { user, session } = await signIn(db, request.body);
      const https = isHttps(request.headers);
      const cookies = [sessionCookie(session, https)];
      if (!trusted) cookies.push(deviceCookie(await trustDevice(db, user.id), https));
      return reply.header("set-cookie", cookies).send(await withAccess(user));
    },
  );

  app.post(
    "/api/auth/sign-out",
    { onRequest, preParsing: ignoreBody, schema: { response: { 204: noContent, 401: problemResponse } } },
    async (request, reply) => {
      await signOut(db, userOf(request));
      return reply
        .code(204)
        .header("set-cookie", expiredSessionCookie(isHttps(request.headers)))
        .send(null);
    },
  );

  app.post(
    "/api/auth/sign-out-everywhere",
    { onRequest, preParsing: ignoreBody, schema: { response: { 204: noContent, 401: problemResponse } } },
    async (request, reply) => {
      await signOutEverywhere(db, userOf(request));
      return reply
        .code(204)
        .header("set-cookie", expiredSessionCookie(isHttps(request.headers)))
        .send(null);
    },
  );

  app.get(
    "/api/auth/me",
    { onRequest, schema: { response: { 200: userResponse, 401: problemResponse, 429: problemResponse } } },
    async (request) => withAccess(await me(db, userOf(request))),
  );

  app.post(
    "/api/me/tour-seen",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: { response: { 204: noContent, 401: problemResponse, 429: problemResponse } },
    },
    async (request, reply) => {
      await markTourSeen(db, userOf(request));
      return reply.code(204).send(null);
    },
  );

  app.patch(
    "/api/me",
    {
      onRequest,
      schema: {
        body: updateMeBody,
        response: { 200: userResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request) => withAccess(await updateMe(db, userOf(request), request.body)),
  );

  app.delete(
    "/api/me",
    {
      onRequest,
      schema: {
        body: deleteAccountBody,
        response: { 204: noContent, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      const user = userOf(request);
      limiter.check([[PASSWORD_CHANGE_USER, user.id]]);
      await deleteAccount(db, user, request.body);
      return reply
        .code(204)
        .header("set-cookie", expiredSessionCookie(isHttps(request.headers)))
        .send(null);
    },
  );

  app.post(
    "/api/me/password",
    {
      onRequest,
      schema: {
        body: changePasswordBody,
        response: { 204: noContent, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      const user = userOf(request);
      limiter.check([[PASSWORD_CHANGE_USER, user.id]]);
      const device = await changePassword(db, user, request.body);
      return reply
        .code(204)
        .header("set-cookie", deviceCookie(device, isHttps(request.headers)))
        .send(null);
    },
  );

  app.post(
    "/api/auth/password-reset",
    {
      schema: {
        body: requestPasswordResetBody,
        response: { 202: accepted, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      const trimmed = trim(request.body.email);
      if (Buffer.byteLength(trimmed) > MAX_EMAIL_BYTES) throw AppError.invalid("email", "must be an email address");
      const email = trimmed.toLowerCase();
      const ip = clientIp(request.headers, request.ip);
      limiter.check([
        [PASSWORD_RESET_IP, ip],
        [PASSWORD_RESET_EMAIL_IP, ip === undefined ? undefined : `${ip} ${email}`],
        [PASSWORD_RESET_EMAIL, email],
      ]);
      const task = requestPasswordReset(db, mailer, publicUrl, request.log, email).catch(
        reportFailure(request, "password reset request failed"),
      );
      track(mailer, task);
      return reply.code(202).send();
    },
  );

  app.post(
    "/api/auth/password-reset/confirm",
    {
      schema: {
        body: confirmPasswordResetBody,
        response: { 204: noContent, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      limiter.check([[PASSWORD_RESET_CONFIRM_IP, clientIp(request.headers, request.ip)]]);
      const device = await confirmPasswordReset(db, request.body);
      return reply
        .code(204)
        .header("set-cookie", deviceCookie(device, isHttps(request.headers)))
        .send(null);
    },
  );

  app.post(
    "/api/me/email-verification",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: { response: { 202: accepted, 401: problemResponse, 422: problemResponse, 429: problemResponse } },
    },
    async (request, reply) => {
      const user = userOf(request);
      limiter.check(emailVerifyKeys(clientIp(request.headers, request.ip), user.id));
      const email = await unverifiedEmail(db, user);
      limiter.check([[EMAIL_VERIFY_EMAIL, email.toLowerCase()]]);
      const task = requestEmailVerification(db, mailer, publicUrl, request.log, user, email).catch(
        reportFailure(request, "email verification request failed"),
      );
      track(mailer, task);
      return reply.code(202).send();
    },
  );

  app.post(
    "/api/auth/email-verification/confirm",
    {
      schema: {
        body: confirmEmailVerificationBody,
        response: { 204: noContent, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      limiter.check([[EMAIL_VERIFY_CONFIRM_IP, clientIp(request.headers, request.ip)]]);
      await confirmEmailVerification(db, request.body);
      return reply.code(204).send(null);
    },
  );
};
