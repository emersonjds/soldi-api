import type { ErrorEvent } from "@sentry/node";
import { describe, expect, it } from "vitest";

import { sentryOptions } from "../../observability.ts";

const DSN = "https://key@o1.ingest.us.sentry.io/2";
const release = "1.2.3";

describe("sentryOptions", () => {
  it("without a DSN, Sentry is off", () => {
    expect(sentryOptions({ dsn: undefined, environment: undefined, release })).toBeUndefined();
    expect(sentryOptions({ dsn: "  ", environment: undefined, release })).toBeUndefined();
    expect(sentryOptions({ dsn: "not a dsn", environment: undefined, release })).toBeUndefined();
  });

  it("with a DSN, the release and environment are set and PII is off", () => {
    const options = sentryOptions({ dsn: DSN, environment: "staging", release });

    expect(new URL(options?.dsn ?? "").host).toBe("o1.ingest.us.sentry.io");
    expect(options?.release).toBe(release);
    expect(options?.environment).toBe("staging");
    expect(options?.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    });
    expect(options?.tracesSampleRate).toBeUndefined();
    expect(options?.tracesSampler).toBeUndefined();
  });

  it("the environment defaults to production", () => {
    expect(sentryOptions({ dsn: DSN, environment: undefined, release })?.environment).toBe("production");
  });

  it("an event leaves without request, user or breadcrumbs and tagged server", async () => {
    const beforeSend = sentryOptions({ dsn: DSN, environment: undefined, release })?.beforeSend;
    const event: ErrorEvent = {
      type: undefined,
      request: { data: '{"amount":"10.00"}', cookies: { session: "abc" } },
      user: { email: "ana@example.com" },
      breadcrumbs: [{ message: "R$ 10,00" }],
    };

    const sent = await beforeSend?.(event, {});

    expect(sent?.request).toBeUndefined();
    expect(sent?.user).toBeUndefined();
    expect(sent?.breadcrumbs).toEqual([]);
    expect(sent?.tags?.side).toBe("server");
  });

  it("an exception leaves with its type and stack but without its text", async () => {
    const beforeSend = sentryOptions({ dsn: DSN, environment: undefined, release })?.beforeSend;
    const stacktrace = { frames: [{ filename: "service.ts", lineno: 3 }] };
    const cause = { type: "DatabaseError", value: "Key (email)=(ana@example.com) already exists" };

    const sent = await beforeSend?.(
      {
        type: undefined,
        exception: { values: [cause, { type: "DrizzleQueryError", value: "params: 10.00", stacktrace }] },
      },
      {},
    );

    expect(sent?.exception?.values).toEqual([
      { type: "DatabaseError", value: "scrubbed" },
      { type: "DrizzleQueryError", value: "scrubbed", stacktrace },
    ]);
  });

  it("drops the Fastify integration, which would report a 500 with its cause", () => {
    const integrations = sentryOptions({ dsn: DSN, environment: undefined, release })?.integrations;
    const kept = typeof integrations === "function" ? integrations([{ name: "Fastify" }, { name: "Http" }]) : [];

    expect(kept.map((integration) => integration.name)).toEqual(["Http"]);
  });
});
