import { captureMessage, type NodeOptions, withScope } from "@sentry/node";
import type { FastifyRequest } from "fastify";

type SentrySettings = { dsn: string | undefined; environment: string | undefined; release: string };

/** D38: Sentry options from `SENTRY_DSN` and `RAILWAY_ENVIRONMENT_NAME`; `undefined` turns Sentry off. */
export const sentryOptions = ({ dsn, environment, release }: SentrySettings): NodeOptions | undefined => {
  const trimmed = dsn?.trim();
  if (!trimmed) return undefined;
  if (!URL.parse(trimmed)?.username) {
    // The DSN itself stays out of the output.
    console.error("SENTRY_DSN is malformed; Sentry is off");
    return undefined;
  }
  return {
    dsn: trimmed,
    release,
    environment: environment ?? "production",
    // Sentry 11's replacement for `sendDefaultPii: false`.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    },
    // D42: errors reach Sentry only through `reportError`; the Fastify integration would send a 500 with its cause.
    integrations: (defaults) => defaults.filter((integration) => integration.name !== "Fastify"),
    beforeSend: ({ request, user, ...event }) => ({
      ...event,
      ...(event.exception?.values && {
        exception: { values: event.exception.values.map((exception) => ({ ...exception, value: "scrubbed" })) },
      }),
      breadcrumbs: [],
      tags: { ...event.tags, side: "server" },
    }),
  };
};

/** Logs at error and reports to Sentry, named after the route template (`GET /api/months/{month}`). */
export const reportError = (request: FastifyRequest, message: string): void => {
  request.log.error(message);
  withScope((scope) => {
    const route = request.routeOptions.url;
    if (route !== undefined) scope.setTransactionName(`${request.method} ${route.replace(/:(\w+)/g, "{$1}")}`);
    captureMessage(message, "error");
  });
};
