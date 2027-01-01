import { sql } from "drizzle-orm";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";

import { buildApp } from "../src/app.ts";
import type { Database } from "../src/shared/db/client.ts";
import { type Mailer, type RecordingMailer, recordingMailer, sentMessages } from "../src/shared/mail/mail.ts";
import { createTestDatabase } from "./database.ts";

export const PASSWORD = "correct horse";

type App = Awaited<ReturnType<typeof buildApp>>;
type Body = Record<string, unknown>;

export const jsonRequest = (url: string, cookie?: string, body?: Body): InjectOptions => ({
  method: "POST",
  url,
  headers: cookie === undefined ? {} : { cookie },
  ...(body !== undefined && { payload: body }),
});

export const forwarded = (request: InjectOptions, from: string): InjectOptions => ({
  ...request,
  headers: { ...request.headers, "x-forwarded-for": from },
});

export const bodyOf = (response: LightMyRequestResponse): unknown => (response.body === "" ? null : response.json());

export const expectRateLimited = (response: LightMyRequestResponse, windowSeconds: number) => {
  expect(response.statusCode).toBe(429);
  const retryAfter = Number(response.headers["retry-after"]);
  expect(retryAfter).toBeGreaterThanOrEqual(1);
  expect(retryAfter).toBeLessThanOrEqual(windowSeconds);
  expect(response.json()).toMatchObject({ type: "urn:soldi:error:rate-limited" });
};

export const tokenIn = (text: string): string => /token=([A-Za-z0-9_-]*)/.exec(text)?.[1] ?? "";

/** The first line holding `needle`, waiting up to 10 s for a detached task to log it. */
export const lineOf = async (lines: string[], needle: string): Promise<string> => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const found = lines
      .join("")
      .split("\n")
      .find((line) => line.includes(needle));
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`nothing logged ${needle}`);
};

export const sessionOf = (app: App, cookie: string | undefined) => {
  const call = async (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: Body) => {
    const response = await app.inject({ ...jsonRequest(url, cookie, body), method });
    return { status: response.statusCode, body: bodyOf(response) as Record<string, unknown> };
  };
  return {
    cookie,
    get: (url: string) => call("GET", url),
    post: (url: string, body: Body) => call("POST", url, body),
    patch: (url: string, body: Body) => call("PATCH", url, body),
    put: (url: string, body: Body) => call("PUT", url, body),
    delete: (url: string, body?: Body) => call("DELETE", url, body),
    list: async (url: string): Promise<Body[]> =>
      (await app.inject({ ...jsonRequest(url, cookie), method: "GET" })).json<Body[]>(),
  };
};

export type Session = ReturnType<typeof sessionOf>;

const firstCookie = (response: LightMyRequestResponse): string => {
  const header = response.headers["set-cookie"];
  return String(Array.isArray(header) ? header[0] : header).split(";")[0] ?? "";
};

/** A database per file, emptied before each test, and an app per test with its own limiter and recording mailer. */
export const useApp = () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: App;
  let mail: RecordingMailer;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
    // D55: a bill registered in a test never pays itself on its registration day, whatever the day of the month;
    // tests of auto-pay set the watermark themselves.
    await testDatabase.db.execute(sql`
      CREATE OR REPLACE FUNCTION registration_day_paid() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN NEW.auto_paid_through := NEW.active_since; RETURN NEW; END $$;
      CREATE OR REPLACE TRIGGER registration_day_paid BEFORE INSERT ON recurring_bills
        FOR EACH ROW EXECUTE FUNCTION registration_day_paid();`);
  });

  afterAll(async () => {
    await testDatabase.drop();
  });

  beforeEach(async () => {
    await testDatabase.db.execute(sql`TRUNCATE users, feature_changes, owner_account CASCADE`);
    mail = recordingMailer();
    app = await buildApp({ db: testDatabase.db, version: "test", mailer: mail });
    // Detached mail tasks still writing would deadlock the next test's TRUNCATE.
    return async () => {
      await sentMessages(mail);
      await app.close();
    };
  });

  const send = (request: InjectOptions, using: App = app) => using.inject(request);

  return {
    db: (): Database => testDatabase.db,
    mail: (): RecordingMailer => mail,
    send,
    post: (url: string, body: Body) => sessionOf(app, undefined).post(url, body),
    buildWith: (mailer: Mailer, lines: string[]): Promise<App> =>
      buildApp({
        db: testDatabase.db,
        version: "test",
        mailer,
        logger: { stream: { write: (line: string) => lines.push(line) } },
      }),
    buildOwned: (ownerId: string | undefined): Promise<App> =>
      buildApp({ db: testDatabase.db, version: "test", ownerId }),
    anotherUser: async (email: string, using: App = app): Promise<Session> => {
      const response = await send(jsonRequest("/api/auth/sign-up", undefined, { email, password: PASSWORD }), using);
      expect(response.statusCode).toBe(201);
      // The sign-up welcome mail is not the mail a test counts.
      if (using === app) {
        await sentMessages(mail);
        const welcome = mail.sent.findIndex(
          (message) => message.to === email && message.subject === "Sua conta no Soldi foi criada",
        );
        if (welcome >= 0) mail.sent.splice(welcome, 1);
      }
      return sessionOf(using, firstCookie(response));
    },
    signIn: async (email: string, password: string): Promise<[number, Session]> => {
      const response = await send(jsonRequest("/api/auth/sign-in", undefined, { email, password }));
      return [response.statusCode, sessionOf(app, response.statusCode === 200 ? firstCookie(response) : undefined)];
    },
  };
};
