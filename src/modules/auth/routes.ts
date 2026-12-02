import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { ignoreBody, signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import { AppError } from "../../shared/http/problem.ts";
import {
  clientIp,
  type Limiter,
  PASSWORD_CHANGE_USER,
  SIGN_IN_EMAIL,
  SIGN_IN_EMAIL_IP,
  SIGN_IN_IP,
  signUpKeys,
} from "../../shared/limits/limits.ts";
import {
  deviceCookie,
  deviceToken,
  expiredSessionCookie,
  isHttps,
  MAX_EMAIL_BYTES,
  sessionCookie,
  trim,
} from "./domain.ts";
import { changePasswordBody, noContent, signInBody, signUpBody, updateMeBody, userResponse } from "./schemas.ts";
import {
  changePassword,
  deviceIsTrusted,
  markTourSeen,
  me,
  signIn,
  signOut,
  signOutEverywhere,
  signUp,
  trustDevice,
  updateMe,
} from "./service.ts";

type AuthOptions = { db: Database; limiter: Limiter };

export const authRoutes: FastifyPluginAsyncZod<AuthOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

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
      const { user, session } = await signUp(db, request.body);
      return reply
        .code(201)
        .header("set-cookie", sessionCookie(session, isHttps(request.headers)))
        .send(user);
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
      return reply.header("set-cookie", cookies).send(user);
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

  app.get("/api/auth/me", { onRequest, schema: { response: { 200: userResponse, 401: problemResponse } } }, (request) =>
    me(db, userOf(request)),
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
    (request) => updateMe(db, userOf(request), request.body),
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
      await changePassword(db, user, request.body);
      return reply.code(204).send(null);
    },
  );
};
