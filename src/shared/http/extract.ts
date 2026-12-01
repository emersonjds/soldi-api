import type { onRequestHookHandler } from "fastify";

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
