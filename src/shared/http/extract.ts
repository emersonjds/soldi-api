import type { onRequestHookHandler, preValidationHookHandler } from "fastify";
import { z } from "zod";

import { AppError } from "./problem.ts";

/** axum's `json_content_type`: `application/json` or any `application/*+json` (the suffix after the last `+`). */
export const JSON_SUFFIX = /^application\/[a-z0-9][^;]*\+json(;|$)/;

/** axum's `Json` checks the content type before reading, so a body-less request without one is a 400 too. */
export const requireJsonContentType: preValidationHookHandler = async (request) => {
  const { body, params } = request.routeOptions.schema ?? {};
  if (body === undefined || request.headers["content-type"] !== undefined) return;
  // axum extracts `Path` before `Json`: a bad path is left to Fastify's params validation, which answers first.
  if (params instanceof z.ZodType && !params.safeParse(request.params).success) return;
  throw AppError.badRequest("Expected request with `Content-Type: application/json`");
};

/** D42: recovery writes skip the write budget, so a stolen session spending it cannot lock the owner out. */
export const WRITE_BUDGET_EXEMPT = [
  ["POST", "/api/auth/sign-out"],
  ["POST", "/api/auth/sign-out-everywhere"],
  ["POST", "/api/me/password"],
  ["DELETE", "/api/me"],
] as const;

const safeMethods = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

export const spendsWriteBudget = (method: string, path: string): boolean =>
  !safeMethods.has(method) &&
  !WRITE_BUDGET_EXEMPT.some(([exemptMethod, exemptPath]) => exemptMethod === method && exemptPath === path);

/** `www.<domain>` answers 308 to the same path on `https://<domain>`, so one host holds the session cookie. */
export const redirectWww: onRequestHookHandler = (request, reply, done) => {
  const host = request.headers.host;
  if (!host?.startsWith("www.")) return done();
  reply.redirect(`https://${host.slice("www.".length)}${request.url}`, 308);
};
