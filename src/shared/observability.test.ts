import { close, type ErrorEvent, init } from "@sentry/node";
import Fastify from "fastify";
import { afterAll, describe, expect, it } from "vitest";

import { AppError, fromDatabaseError, registerProblemHandlers } from "./http/problem.ts";
import { sentryOptions } from "./observability.ts";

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

  it("drops the Fastify integration, which would report a 500 with its cause", () => {
    const integrations = sentryOptions({ dsn: DSN, environment: undefined, release })?.integrations;
    const kept = typeof integrations === "function" ? integrations([{ name: "Fastify" }, { name: "Http" }]) : [];

    expect(kept.map((integration) => integration.name)).toEqual(["Http"]);
  });
});

const monthsApp = () => {
  const app = Fastify();
  registerProblemHandlers(app);
  app.get("/api/months/:month", () => {
    throw AppError.internal("database", new Error("secret cause"));
  });
  return app;
};

describe("route scope", () => {
  afterAll(() => close());

  it("without Sentry, the request runs untouched", async () => {
    expect((await monthsApp().inject("/api/months/2026-11")).statusCode).toBe(500);
  });

  it("an event names the route template, not the path, and carries no cause", async () => {
    const events: ErrorEvent[] = [];
    init({
      dsn: DSN,
      defaultIntegrations: false,
      transport: () => ({ send: async () => ({}), flush: async () => true }),
      beforeSend: (event) => {
        events.push(event);
        return null;
      },
    });

    expect((await monthsApp().inject("/api/months/2026-11")).statusCode).toBe(500);

    expect(events).toHaveLength(1);
    expect(events[0]?.transaction).toBe("GET /api/months/{month}");
    expect(events[0]?.message).toBe("internal error: database");
    expect(JSON.stringify(events[0])).not.toContain("secret cause");
  });
});

const logged = async (error: AppError): Promise<string> => {
  const lines: string[] = [];
  const app = Fastify({
    logger: { stream: { write: (line: string) => lines.push(line) } },
    disableRequestLogging: true,
  });
  registerProblemHandlers(app);
  app.get("/", () => {
    throw error;
  });
  await app.inject("/");
  await app.close();
  return lines.join("");
};

describe("problem logging", () => {
  it("an internal error logs its category at error and its cause only at warn", async () => {
    const cause = "Cannot use a pool after calling end on the pool";
    const text = await logged(fromDatabaseError(new Error(cause)));
    const line = (level: number): string => {
      const found = text.split("\n").find((entry) => entry.includes(`"level":${level}`));
      if (found === undefined) throw new Error(`no level ${level}: ${text}`);
      return found;
    };

    expect(line(50)).toContain("internal error: database");
    expect(line(50)).not.toContain(cause);
    expect(line(40)).toContain(cause);
    expect(await logged(AppError.busy())).toContain('"level":50');
    expect(await logged(AppError.notFound())).toBe("");
  });
});
