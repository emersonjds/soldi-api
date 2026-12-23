import { close, type ErrorEvent, init } from "@sentry/node";
import Fastify from "fastify";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { AppError, fromDatabaseError, registerProblemHandlers } from "../../../http/problem.ts";

const DSN = "https://key@o1.ingest.us.sentry.io/2";
const databaseUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";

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

const lineAt = (text: string, level: number): string => {
  const found = text.split("\n").find((entry) => entry.includes(`"level":${level}`));
  if (found === undefined) throw new Error(`no level ${level}: ${text}`);
  return found;
};

const loggedCause = async (cause: unknown) =>
  JSON.parse(lineAt(await logged(AppError.internal("other", cause)), 40)).cause;

describe("problem logging", () => {
  it("an internal error logs its category at error and its cause only at warn", async () => {
    const cause = "Cannot use a pool after calling end on the pool";
    const text = await logged(fromDatabaseError(new Error(cause)));

    expect(lineAt(text, 50)).toContain("internal error: database");
    expect(lineAt(text, 40)).toContain("internal error cause");
    expect(text).not.toContain(cause);
    expect(await logged(AppError.busy())).toContain('"level":50');
    expect(await logged(AppError.notFound())).toBe("");
  });

  it("a database error logs its code and names, never the value it quotes", async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    const loggedFailure = async (text: string, values: unknown[] = []) => {
      const failure: unknown = await client.query(text, values).then(
        () => new Error("expected the query to fail"),
        (error: unknown) => error,
      );
      const output = await logged(fromDatabaseError(failure));
      expect(output).not.toContain("private-value");
      return JSON.parse(lineAt(output, 40)).cause;
    };
    try {
      await client.query(
        "CREATE TEMP TABLE sample (note text, amount int NOT NULL, CONSTRAINT one_note EXCLUDE (note WITH =))",
      );
      await client.query("INSERT INTO sample VALUES ('private-value', 1)");

      expect(await loggedFailure("SELECT $1::numeric", ["private-value"])).toEqual({ code: "22P02" });
      expect(await loggedFailure("INSERT INTO sample VALUES ('private-value', NULL)")).toEqual({
        code: "23502",
        table: "sample",
        column: "amount",
      });
      expect(await loggedFailure("INSERT INTO sample VALUES ('private-value', 2)")).toEqual({
        code: "23P01",
        constraint: "one_note",
        table: "sample",
      });
    } finally {
      await client.end();
    }
  });

  it("any other cause logs its class, code and stack frames, never its message", async () => {
    const refused = Object.assign(new TypeError("private-value\n    at private-value"), { code: "ECONNREFUSED" });

    const cause = await loggedCause(refused);

    expect(cause).toEqual({ error: "TypeError", code: "ECONNREFUSED", stack: expect.stringMatching(/^ {4}at /) });
    expect(cause.stack).toContain("observability.test.ts");
    expect(cause.stack).not.toContain("private-value");
    expect(await loggedCause("private-value")).toEqual({ error: "string" });
  });
});
