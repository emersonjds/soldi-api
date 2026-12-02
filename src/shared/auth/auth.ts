import type { FastifyInstance, FastifyRequest, onRequestHookHandler, preParsingHookHandler } from "fastify";

import { hashToken, isCrossSiteWrite, sessionToken } from "../../modules/auth/domain.ts";
import { findByToken } from "../../modules/auth/repository.ts";
import { autoPay } from "../../modules/bills/service.ts";
import type { Executor } from "../db/client.ts";
import { spendsWriteBudget } from "../http/extract.ts";
import { AppError, logCause, toAppError } from "../http/problem.ts";
import { type Limiter, writeKeys } from "../limits/limits.ts";
import { reportError } from "../observability/observability.ts";
import { todaySaoPaulo } from "../today/today.ts";

/** The signed-in caller, from the session cookie. */
export type CurrentUser = { id: string; sessionId: string };

/** The signed-in caller; D55: the bills auto-pay catch-up runs first, and its failure only logs. */
export const currentUser = async (request: FastifyRequest, db: Executor, limiter: Limiter): Promise<CurrentUser> => {
  const token = sessionToken(request.headers);
  if (token === undefined) throw AppError.unauthorized();
  const user = await findByToken(db, hashToken(token));
  if (user === undefined) throw AppError.unauthorized();
  const [path = ""] = request.url.split("?", 1);
  if (spendsWriteBudget(request.method, path)) limiter.check(writeKeys(user.id));
  try {
    await autoPay(db, user.id, todaySaoPaulo());
  } catch (error) {
    reportError(request, `auto-pay catch-up failed error=${logCause(request.log, toAppError(error))}`);
  }
  return user;
};

const CURRENT_USER = "currentUser";

export const decorateCurrentUser = (app: FastifyInstance): void => {
  app.decorateRequest(CURRENT_USER, null);
};

/** Route `onRequest` hook: the caller is resolved before the body is read, as the Rust extractor runs before `JsonBody`. */
export const signedIn =
  (db: Executor, limiter: Limiter) =>
  async (request: FastifyRequest): Promise<void> => {
    request.setDecorator(CURRENT_USER, await currentUser(request, db, limiter));
  };

/** Route `preParsing` hook for routes the Rust server gives no `JsonBody`: whatever body arrives is never parsed. */
export const ignoreBody: preParsingHookHandler = async (request, _reply, payload) => {
  delete request.headers["content-type"];
  delete request.headers["content-length"];
  delete request.headers["transfer-encoding"];
  return payload;
};

/** The caller resolved by `signedIn`. */
export const userOf = (request: FastifyRequest): CurrentUser => request.getDecorator<CurrentUser>(CURRENT_USER);

/** Answers 403 to cross-site browser writes before any handler runs. */
export const rejectCrossSiteWrites: onRequestHookHandler = (request, _reply, done) => {
  const authority = request.headers[":authority"];
  const crossSite = isCrossSiteWrite(request.method, request.headers, Array.isArray(authority) ? undefined : authority);
  done(crossSite ? AppError.forbidden() : undefined);
};
