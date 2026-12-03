import type { onSendHookHandler } from "fastify";

/** D40: what a browser may load from Soldi's pages and the API docs. */
const pagesPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self' https://*.ingest.sentry.io https://*.ingest.us.sentry.io; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/** D40: `/api` answers are JSON, so they load nothing. */
const jsonPolicy = "default-src 'none'; frame-ancestors 'none'";

const securityHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
};

export const setSecurityHeaders: onSendHookHandler = (request, reply, payload, done) => {
  const [path = ""] = request.url.split("?");
  const json = (path === "/api" || path.startsWith("/api/")) && !path.startsWith("/api/docs");
  const headers = {
    ...securityHeaders,
    "content-security-policy": json ? jsonPolicy : pagesPolicy,
    // SOL-238: balances and profile answers never stay in a shared device's or intermediate cache.
    ...(json && path !== "/api/health" && { "cache-control": "no-store" }),
  };
  for (const [name, value] of Object.entries(headers)) {
    if (!reply.hasHeader(name)) reply.header(name, value);
  }
  done(null, payload);
};
