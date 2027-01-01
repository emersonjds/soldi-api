import { sql } from "drizzle-orm";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import { bodyOf, expectRateLimited } from "../../../../../test/harness.ts";
import { buildApp } from "../../../../app.ts";
import type { Database } from "../../../../shared/db/client.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import { hashToken } from "../../domain.ts";

const PASSWORD = "correct horse";
// A stored argon2id PHC string for "correct horse" (see the card spec).
const STORED_PHC_FIXTURE =
  "$argon2id$v=19$m=19456,t=2,p=1$c29sZGktcnVzdC1maXh0dQ$bu3c+nlckPihuEJg4Ip1ZbHSOn2Hk+WgeCVsrslyMRM";
const SLOW_TEST_MS = 60_000;

type App = Awaited<ReturnType<typeof buildApp>>;
type Method = "GET" | "POST" | "PATCH";
type Body = Record<string, unknown>;

const setCookies = (response: LightMyRequestResponse): string[] => {
  const header = response.headers["set-cookie"];
  if (header === undefined) return [];
  return Array.isArray(header) ? header : [String(header)];
};

const sessionCookieOf = (response: LightMyRequestResponse): string => setCookies(response)[0]?.split(";")[0] ?? "";

const deviceCookieOf = (response: LightMyRequestResponse): string => {
  const device = setCookies(response).find((line) => line.startsWith("soldi_device="));
  if (device === undefined) throw new Error("no device cookie");
  return device.split(";")[0] ?? "";
};

const jsonRequest = (method: Method, url: string, cookie?: string, body?: Body): InjectOptions => ({
  method,
  url,
  headers: cookie === undefined ? {} : { cookie },
  ...(body !== undefined && { payload: body }),
});

const forwarded = (request: InjectOptions, from: string): InjectOptions => ({
  ...request,
  headers: { ...request.headers, "x-forwarded-for": from },
});

const withCookie = (request: InjectOptions, cookie: string): InjectOptions => ({
  ...request,
  headers: { ...request.headers, cookie },
});

const signInRequest = (email: string, password: string): InjectOptions =>
  jsonRequest("POST", "/api/auth/sign-in", undefined, { email, password });

const signUpRequest = (email: string): InjectOptions =>
  jsonRequest("POST", "/api/auth/sign-up", undefined, { email, password: PASSWORD });

const createSession = (app: App, cookie: string | undefined) => {
  const call = async (method: Method, url: string, body?: Body) => {
    const response = await app.inject(jsonRequest(method, url, cookie, body));
    return { status: response.statusCode, body: bodyOf(response) as Record<string, unknown> };
  };
  return {
    cookie,
    get: (url: string) => call("GET", url),
    post: (url: string, body: Body) => call("POST", url, body),
    patch: (url: string, body: Body) => call("PATCH", url, body),
  };
};

type Session = ReturnType<typeof createSession>;

describe("auth routes", () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Database;
  let app: App;

  const send = (request: InjectOptions) => app.inject(request);

  const anotherUser = async (email: string): Promise<Session> => {
    const response = await send(signUpRequest(email));
    expect(response.statusCode).toBe(201);
    return createSession(app, sessionCookieOf(response));
  };

  const signIn = async (email: string, password: string): Promise<[number, Session]> => {
    const response = await send(signInRequest(email, password));
    const cookie = response.statusCode === 200 ? sessionCookieOf(response) : undefined;
    return [response.statusCode, createSession(app, cookie)];
  };

  const devicesOf = async (email: string): Promise<number> => {
    const { rows } = await db.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM trusted_devices d JOIN users u ON u.id = d.user_id WHERE u.email = ${email}`,
    );
    return rows[0]?.count ?? -1;
  };

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
    db = testDatabase.db;
  });

  afterAll(async () => {
    await testDatabase.drop();
  });

  beforeEach(async () => {
    await db.execute(sql`TRUNCATE users, feature_changes CASCADE`);
    app = await buildApp({ db, version: "test" });
    return () => app.close();
  });

  it("every_session_answer_tells_the_account_what_it_sees", async () => {
    const created = await send(signUpRequest("ana@example.com"));
    expect(created.json()).toMatchObject({ admin: false, features: [] });
    const owned = await buildApp({ db, version: "test", ownerId: created.json().id });
    const answersOf = async (email: string) => {
      const signedIn = await owned.inject(signInRequest(email, PASSWORD));
      const session = createSession(owned, sessionCookieOf(signedIn));
      const me = await session.get("/api/auth/me");
      const renamed = await session.patch("/api/me", { name: "Renamed" });
      return [signedIn.json(), me.body, renamed.body].map(({ admin, features }) => ({ admin, features }));
    };

    await db.execute(sql`INSERT INTO feature_changes (feature, state) VALUES ('cards', 'only-me')`);
    const other = await owned.inject(signUpRequest("bia@example.com"));
    expect(other.json()).toMatchObject({ admin: false, features: [] });
    expect(await answersOf("ana@example.com")).toEqual(Array(3).fill({ admin: true, features: ["cards"] }));
    expect(await answersOf("bia@example.com")).toEqual(Array(3).fill({ admin: false, features: [] }));

    await db.execute(sql`INSERT INTO feature_changes (feature, state) VALUES ('cards', 'everyone')`);
    const third = await owned.inject(signUpRequest("caio@example.com"));
    expect(third.json()).toMatchObject({ admin: false, features: ["cards"] });
    await owned.close();
  });

  it("creates_no_account_when_the_menus_cannot_be_read", async () => {
    await db.execute(sql`ALTER TABLE feature_changes RENAME TO feature_changes_away`);
    const failed = await send(signUpRequest("ana@example.com"));
    await db.execute(sql`ALTER TABLE feature_changes_away RENAME TO feature_changes`);

    expect(failed.statusCode).toBe(500);
    expect((await send(signUpRequest("ana@example.com"))).statusCode).toBe(201);
  });

  it("sign_up_then_me_then_sign_out_ends_the_session", async () => {
    const response = await send(
      jsonRequest("POST", "/api/auth/sign-up", undefined, { email: " Ana@Example.com ", password: PASSWORD }),
    );
    expect(response.statusCode).toBe(201);
    const [setCookie = ""] = setCookies(response);
    expect(setCookie.startsWith("soldi_session=")).toBe(true);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    const user = createSession(app, sessionCookieOf(response));
    const created = response.json();
    expect(created.email).toBe("ana@example.com");
    expect(created.name).toBe("ana");
    expect(created.onboarded).toBe(false);
    expect(created.email_verified).toBe(false);

    expect(await user.get("/api/auth/me")).toEqual({ status: 200, body: created });

    const signOut = await send(jsonRequest("POST", "/api/auth/sign-out", user.cookie));
    expect(signOut.statusCode).toBe(204);
    expect(setCookies(signOut)[0]).toContain("Max-Age=0");

    const me = await user.get("/api/auth/me");
    expect(me.status).toBe(401);
    expect(me.body.type).toBe("urn:soldi:error:unauthorized");
  });

  it("bodyless_routes_ignore_whatever_body_comes_with_them", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const cases = [
      ["/api/me/tour-seen", ana.cookie, "application/json", ""],
      ["/api/me/tour-seen", ana.cookie, "text/plain", "x"],
      ["/api/auth/sign-out", ana.cookie, "application/json", "{"],
      ["/api/auth/sign-out-everywhere", bia.cookie, "text/plain", "x"],
    ] as const;
    for (const [url, cookie = "", contentType, payload] of cases) {
      const response = await send({ method: "POST", url, headers: { cookie, "content-type": contentType }, payload });
      expect(response.statusCode, url).toBe(204);
    }
  });

  it("sign_up_seeds_settings_and_default_categories_in_its_transaction", async () => {
    await anotherUser("ana@example.com");

    const { rows: settings } = await db.execute<{ opening_date: string }>(sql`SELECT opening_date::text FROM settings`);
    expect(settings).toEqual([{ opening_date: todaySaoPaulo() }]);
    const { rows: categories } = await db.execute<{ row: string }>(
      sql`SELECT concat_ws('|', c.name, c.kind, c.icon, c.color, c.is_savings::text, c.is_card_group::text, p.name) AS row
          FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
          ORDER BY p.name COLLATE "C" NULLS FIRST, c.name COLLATE "C"`,
    );
    expect(categories.map(({ row }) => row)).toEqual([
      "Alimentação|daily|utensils|cat-1|false|false",
      "Assinaturas|bill|repeat|cat-10|false|false",
      "Cartão|bill|credit-card|cat-9|false|true",
      "Casa|bill|home|cat-6|false|false",
      "Economia|bill|piggy-bank|cat-13|true|false",
      "Educação|bill|graduation-cap|cat-7|false|false",
      "Extra|income|sparkles|cat-12|false|false",
      "Família|daily|users|cat-12|false|false",
      "Gasto|daily|wallet|cat-2|false|false",
      "Lazer|daily|gamepad-2|cat-5|false|false",
      "Reembolso|income|undo-2|cat-1|false|false",
      "Resgate|income|piggy-bank|cat-2|true|false",
      "Salário|income|briefcase|cat-11|false|false",
      "Saúde|bill|heart-pulse|cat-4|false|false",
      "Transporte|daily|bus|cat-3|false|false",
      "Veículo|bill|car|cat-8|false|false",
      "Comer fora|daily|utensils-crossed|cat-1|false|false|Alimentação",
      "Mercado|daily|shopping-cart|cat-1|false|false|Alimentação",
      "iFood|daily|bike|cat-1|false|false|Alimentação",
      "Aluguel|bill|key-round|cat-6|false|false|Casa",
      "Condomínio|bill|building-2|cat-6|false|false|Casa",
      "Financiamento|bill|landmark|cat-6|false|false|Casa",
      "Gás|bill|flame|cat-6|false|false|Casa",
      "Internet|bill|wifi|cat-6|false|false|Casa",
      "Luz|bill|zap|cat-6|false|false|Casa",
      "Água|bill|droplets|cat-6|false|false|Casa",
      "Cursos|bill|book-open|cat-7|false|false|Educação",
      "Escola|bill|school|cat-7|false|false|Educação",
      "Material|daily|pencil|cat-7|false|false|Educação",
      "Mesada|bill|hand-coins|cat-12|false|false|Família",
      "Pets|daily|paw-print|cat-12|false|false|Família",
      "Presentes|daily|gift|cat-12|false|false|Família",
      "Viagem|daily|plane|cat-5|false|false|Lazer",
      "Consultas|daily|stethoscope|cat-4|false|false|Saúde",
      "Farmácia|daily|pill|cat-4|false|false|Saúde",
      "Plano de saúde|bill|shield-plus|cat-4|false|false|Saúde",
      "Combustível|daily|fuel|cat-3|false|false|Transporte",
      "Uber|daily|car-taxi-front|cat-3|false|false|Transporte",
      "IPVA|bill|file-text|cat-8|false|false|Veículo",
      "Parcela|bill|receipt|cat-8|false|false|Veículo",
      "Seguro|bill|shield|cat-8|false|false|Veículo",
    ]);
  });

  it("sign_up_keeps_a_given_name", async () => {
    const response = await send(
      jsonRequest("POST", "/api/auth/sign-up", undefined, {
        email: "bia@example.com",
        password: PASSWORD,
        name: "  Bia Souza ",
      }),
    );

    expect(response.statusCode).toBe(201);
    expect(response.json().name).toBe("Bia Souza");
  });

  it("sign_up_refuses_bad_input_and_taken_emails", async () => {
    await anotherUser("ana@example.com");
    const anonymous = createSession(app, undefined);

    const badEmail = await anonymous.post("/api/auth/sign-up", { email: "not-an-email", password: PASSWORD });
    expect(badEmail.status).toBe(422);
    expect(badEmail.body).toMatchObject({ errors: [{ field: "email" }] });

    const shortPassword = await anonymous.post("/api/auth/sign-up", { email: "bia@example.com", password: "short" });
    expect(shortPassword.status).toBe(422);
    expect(shortPassword.body).toMatchObject({ errors: [{ field: "password" }] });

    const taken = await anonymous.post("/api/auth/sign-up", { email: "ANA@example.com", password: PASSWORD });
    expect(taken.status).toBe(409);
    expect(taken.body.type).toBe("urn:soldi:error:email-taken");

    const unknownField = await anonymous.post("/api/auth/sign-up", {
      email: "c@example.com",
      password: PASSWORD,
      role: "admin",
    });
    expect(unknownField.status).toBe(422);
    expect(unknownField.body).toMatchObject({ errors: [{ field: "role" }] });
  });

  it("sign_in_accepts_any_email_case_and_sets_a_cookie", async () => {
    await anotherUser("ana@example.com");

    const response = await send(signInRequest("ANA@example.com", PASSWORD));

    expect(response.statusCode).toBe(200);
    const user = createSession(app, sessionCookieOf(response));
    expect(response.json().email).toBe("ana@example.com");
    expect((await user.get("/api/auth/me")).status).toBe(200);
  });

  it("a_user_row_holding_an_older_password_hash_signs_in", async () => {
    await db.execute(
      sql`INSERT INTO users (email, name, password_hash) VALUES ('ana@example.com', 'Ana', ${STORED_PHC_FIXTURE})`,
    );

    const response = await send(signInRequest("ana@example.com", PASSWORD));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ email: "ana@example.com", name: "Ana" });
  });

  it("a_session_cookie_from_this_server_is_found_by_its_sha256", async () => {
    const response = await send(signUpRequest("ana@example.com"));
    const token = sessionCookieOf(response).split("=")[1] ?? "";

    const { rows } = await db.execute<{ user_id: string }>(
      sql`SELECT user_id FROM sessions WHERE token_hash = sha256(convert_to(${token}, 'UTF8')) AND expires_at > now()`,
    );

    expect(rows).toEqual([{ user_id: response.json().id }]);
  });

  it("wrong_password_and_unknown_email_get_the_same_401", async () => {
    await anotherUser("ana@example.com");
    const anonymous = createSession(app, undefined);

    const wrong = await anonymous.post("/api/auth/sign-in", { email: "ana@example.com", password: "wrong horse" });
    const unknown = await anonymous.post("/api/auth/sign-in", { email: "nobody@example.com", password: PASSWORD });

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.type).toBe("urn:soldi:error:invalid-credentials");
  });

  it("behind_https_the_cookie_is_host_prefixed_and_secure", async () => {
    const request = signUpRequest("ana@example.com");

    const response = await send({ ...request, headers: { ...request.headers, "x-forwarded-proto": "https" } });

    const [setCookie = ""] = setCookies(response);
    expect(setCookie.startsWith("__Host-soldi_session=")).toBe(true);
    expect(setCookie).toContain("Secure");
    const me = jsonRequest("GET", "/api/auth/me", sessionCookieOf(response));
    expect((await send({ ...me, headers: { ...me.headers, "x-forwarded-proto": "https" } })).statusCode).toBe(200);
  });

  it("over_https_the_plain_cookie_is_ignored", async () => {
    const user = await anotherUser("ana@example.com");
    const me = jsonRequest("GET", "/api/auth/me", user.cookie);

    expect((await send({ ...me, headers: { ...me.headers, "x-forwarded-proto": "https" } })).statusCode).toBe(401);
  });

  it("a_cross_site_write_is_forbidden", async () => {
    const user = await anotherUser("ana@example.com");
    const request = jsonRequest("POST", "/api/auth/sign-out", user.cookie);

    const response = await send({ ...request, headers: { ...request.headers, "sec-fetch-site": "cross-site" } });

    expect(response.statusCode).toBe(403);
    expect((await user.get("/api/auth/me")).status).toBe(200);
  });

  it("a_malformed_body_is_a_400_problem", async () => {
    const response = await send({
      method: "POST",
      url: "/api/auth/sign-in",
      headers: { "content-type": "application/json" },
      payload: "{",
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["content-type"]).toBe("application/problem+json");
  });

  it("tour_seen_starts_false_and_sticks_once_marked", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    expect((await ana.get("/api/auth/me")).body.tour_seen).toBe(false);

    expect((await ana.post("/api/me/tour-seen", {})).status).toBe(204);
    expect((await ana.post("/api/me/tour-seen", {})).status).toBe(204);

    expect((await ana.get("/api/auth/me")).body.tour_seen).toBe(true);
    expect((await bia.get("/api/auth/me")).body.tour_seen).toBe(false);
  });

  it("tour_seen_needs_a_session", async () => {
    const { status, body } = await createSession(app, undefined).post("/api/me/tour-seen", {});

    expect(status).toBe(401);
    expect(body.type).toBe("urn:soldi:error:unauthorized");
  });

  it("rename_trims_and_returns_the_user", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");

    const { status, body: user } = await ana.patch("/api/me", { name: "  Ana Souza " });

    expect(status).toBe(200);
    expect(user.name).toBe("Ana Souza");
    expect(user.email).toBe("ana@example.com");
    expect((await ana.get("/api/auth/me")).body).toEqual(user);
    expect((await bia.get("/api/auth/me")).body.name).toBe("bia");
    const sixty = "x".repeat(60);
    const renamed = await ana.patch("/api/me", { name: sixty });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe(sixty);
  });

  it("rename_refuses_blank_long_and_nul_names", async () => {
    const ana = await anotherUser("ana@example.com");

    for (const name of ["   ", "x".repeat(61), "a\0b"]) {
      const { status, body } = await ana.patch("/api/me", { name });
      expect(status, JSON.stringify(name)).toBe(422);
      expect(body).toMatchObject({ errors: [{ field: "name" }] });
    }
    expect((await ana.get("/api/auth/me")).body.name).toBe("ana");
  });

  it("a_wrong_current_password_changes_nothing", async () => {
    const ana = await anotherUser("ana@example.com");
    const [, anaPhone] = await signIn("ana@example.com", PASSWORD);

    const { status, body } = await ana.post("/api/me/password", {
      current_password: "wrong horse",
      new_password: "battery staple",
    });

    expect(status).toBe(422);
    expect(body.type).toBe("urn:soldi:error:wrong-password");
    expect((await ana.get("/api/auth/me")).status).toBe(200);
    expect((await anaPhone.get("/api/auth/me")).status).toBe(200);
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(200);
  });

  it("a_short_new_password_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");
    const [, anaPhone] = await signIn("ana@example.com", PASSWORD);

    const { status, body } = await ana.post("/api/me/password", { current_password: PASSWORD, new_password: "short" });

    expect(status).toBe(422);
    expect(body).toMatchObject({ errors: [{ field: "password" }] });
    expect((await anaPhone.get("/api/auth/me")).status).toBe(200);
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(200);
  });

  it("changing_the_password_ends_only_the_other_sessions", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const [, anaPhone] = await signIn("ana@example.com", PASSWORD);

    const { status, body } = await ana.post("/api/me/password", {
      current_password: PASSWORD,
      new_password: "battery staple",
    });

    expect(status, JSON.stringify(body)).toBe(204);
    expect((await ana.get("/api/auth/me")).status).toBe(200);
    expect((await anaPhone.get("/api/auth/me")).status).toBe(401);
    expect((await bia.get("/api/auth/me")).status).toBe(200);
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(401);
    expect((await signIn("ana@example.com", "battery staple"))[0]).toBe(200);
    expect((await signIn("bia@example.com", PASSWORD))[0]).toBe(200);
  });

  it("sign_out_everywhere_ends_every_session_and_trusted_device_of_the_caller", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const [, anaPhone] = await signIn("ana@example.com", PASSWORD);
    await signIn("bia@example.com", PASSWORD);
    expect(await devicesOf("ana@example.com")).toBeGreaterThan(0);

    const response = await send(jsonRequest("POST", "/api/auth/sign-out-everywhere", ana.cookie));

    expect(response.statusCode).toBe(204);
    const [cleared = ""] = setCookies(response);
    expect(cleared.startsWith("soldi_session=;")).toBe(true);
    expect(cleared).toContain("Max-Age=0");
    expect((await ana.get("/api/auth/me")).status).toBe(401);
    expect((await anaPhone.get("/api/auth/me")).status).toBe(401);
    expect((await bia.get("/api/auth/me")).status).toBe(200);
    expect(await devicesOf("ana@example.com")).toBe(0);
    expect(await devicesOf("bia@example.com")).toBeGreaterThan(0);
  });

  it("account_routes_need_a_session", async () => {
    const anonymous = createSession(app, undefined);

    const answers = [
      await anonymous.patch("/api/me", { name: "Ana" }),
      await anonymous.post("/api/me/password", { current_password: PASSWORD, new_password: "battery staple" }),
      await anonymous.post("/api/auth/sign-out-everywhere", {}),
    ];

    for (const { status, body } of answers) {
      expect(status).toBe(401);
      expect(body.type).toBe("urn:soldi:error:unauthorized");
    }
  });

  it("account_writes_from_another_origin_are_forbidden", async () => {
    const ana = await anotherUser("ana@example.com");
    const requests: [Method, string, Body | undefined][] = [
      ["PATCH", "/api/me", { name: "Eve" }],
      ["POST", "/api/me/password", { current_password: PASSWORD, new_password: "battery staple" }],
      ["POST", "/api/auth/sign-out-everywhere", undefined],
    ];

    for (const [method, url, body] of requests) {
      const request = jsonRequest(method, url, ana.cookie, body);
      const response = await send({
        ...request,
        headers: { ...request.headers, origin: "https://evil.example", host: "soldi.app" },
      });
      expect(response.statusCode, url).toBe(403);
    }

    expect((await ana.get("/api/auth/me")).body.name).toBe("ana");
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(200);
  });

  it(
    "one_email_gets_ten_sign_ins_per_ip_and_a_hundred_overall_without_touching_the_database",
    async () => {
      // Its own database: the pool is closed before the last attempt.
      const ownDatabase = await createTestDatabase();
      const ownApp = await buildApp({ db: ownDatabase.db, version: "test" });
      try {
        const ownSend = (request: InjectOptions) => ownApp.inject(request);
        for (const email of ["ana@example.com", "bia@example.com"]) {
          expect((await ownSend(signUpRequest(email))).statusCode).toBe(201);
        }
        const attempt = (email: string, password: string, from: string) =>
          ownSend(forwarded(signInRequest(email, password), from));
        const guess = (from: string) => attempt("ana@example.com", "wrong horse", from);
        for (let count = 0; count < 10; count += 1) expect((await guess("203.0.113.1")).statusCode).toBe(401);
        expectRateLimited(await guess("203.0.113.1"), 900);
        expect((await attempt("bia@example.com", PASSWORD, "203.0.113.1")).statusCode).toBe(200);
        for (let ip = 2; ip <= 9; ip += 1) {
          for (let count = 0; count < 10; count += 1) {
            expect((await guess(`203.0.113.${ip}`)).statusCode, String(ip)).toBe(401);
          }
        }

        expect((await attempt("ana@example.com", PASSWORD, "198.51.100.7")).statusCode).toBe(200);
        for (let count = 0; count < 9; count += 1) expect((await guess("203.0.113.10")).statusCode).toBe(401);

        expect((await attempt("bia@example.com", PASSWORD, "203.0.113.11")).statusCode).toBe(200);

        await ownDatabase.pool.end();
        expectRateLimited(await attempt(" ANA@Example.com ", PASSWORD, "203.0.113.11"), 900);
      } finally {
        await ownApp.close();
        await ownDatabase.drop();
      }
    },
    SLOW_TEST_MS,
  );

  it("an_email_over_254_bytes_is_refused_before_spending_the_ip_budget", async () => {
    const long = `${"a".repeat(243)}@example.com`;
    expect(long.length).toBe(255);
    for (let count = 0; count < 21; count += 1) {
      const response = await send(forwarded(signInRequest(long, "wrong horse"), "203.0.113.1"));
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ errors: [{ field: "email" }] });
    }

    const response = await send(forwarded(signInRequest("ana@example.com", "wrong horse"), "203.0.113.1"));
    expect(response.statusCode).toBe(401);
  });

  it(
    "the_twenty_first_sign_in_from_one_ip_is_limited_even_with_forged_forwarded_entries",
    async () => {
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await send(
          forwarded(signInRequest(`user${attempt}@example.com`, "wrong horse"), `198.51.100.${attempt}, 203.0.113.7`),
        );
        expect(response.statusCode, String(attempt)).toBe(401);
      }

      expectRateLimited(await send(forwarded(signInRequest("late@example.com", "wrong horse"), "203.0.113.7")), 900);
      const elsewhere = await send(
        forwarded(signInRequest("late@example.com", "wrong horse"), "203.0.113.7, 203.0.113.8"),
      );
      expect(elsewhere.statusCode).toBe(401);
    },
    SLOW_TEST_MS,
  );

  it(
    "a_malformed_forwarded_header_falls_back_to_the_peer_address",
    async () => {
      const fromPeer = (request: InjectOptions, peer: string): InjectOptions => ({
        ...forwarded(request, "not-an-ip"),
        remoteAddress: peer,
      });
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const request = signInRequest(`user${attempt}@example.com`, "wrong horse");
        expect((await send(fromPeer(request, "198.51.100.9"))).statusCode, String(attempt)).toBe(401);
      }

      expectRateLimited(await send(fromPeer(signInRequest("late@example.com", "wrong horse"), "198.51.100.9")), 900);
      const otherPeer = await send(fromPeer(signInRequest("late@example.com", "wrong horse"), "198.51.100.10"));
      expect(otherPeer.statusCode).toBe(401);
    },
    SLOW_TEST_MS,
  );

  it(
    "the_eleventh_sign_up_from_one_ip_is_limited",
    async () => {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await send(forwarded(signUpRequest(`user${attempt}@example.com`), "192.0.2.1"));
        expect(response.statusCode, String(attempt)).toBe(201);
      }

      expectRateLimited(await send(forwarded(signUpRequest("late@example.com"), "192.0.2.1")), 3600);
      const elsewhere = await send(forwarded(signUpRequest("late@example.com"), "192.0.2.2"));
      expect(elsewhere.statusCode).toBe(201);
    },
    SLOW_TEST_MS,
  );

  it(
    "a_taken_email_spends_the_sign_up_budget_like_a_new_one",
    async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const created = await send(forwarded(signUpRequest(`user${attempt}@example.com`), "192.0.2.1"));
        expect(created.statusCode, String(attempt)).toBe(201);
        const taken = await send(forwarded(signUpRequest(`USER${attempt}@example.com`), "192.0.2.1"));
        expect(taken.statusCode, String(attempt)).toBe(409);
      }

      expectRateLimited(await send(forwarded(signUpRequest("user0@example.com"), "192.0.2.1")), 3600);
    },
    SLOW_TEST_MS,
  );

  it("a_taken_email_with_a_short_password_is_a_422_not_a_409", async () => {
    await anotherUser("ana@example.com");

    const { status, body } = await createSession(app, undefined).post("/api/auth/sign-up", {
      email: "ana@example.com",
      password: "short",
    });

    expect(status).toBe(422);
    expect(body).toMatchObject({ errors: [{ field: "password" }] });
  });

  it(
    "the_eleventh_password_change_is_limited_for_that_user_only",
    async () => {
      const ana = await anotherUser("ana@example.com");
      const bia = await anotherUser("bia@example.com");
      const body = { current_password: "wrong horse", new_password: "battery staple" };
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect((await ana.post("/api/me/password", body)).status, String(attempt)).toBe(422);
      }

      expectRateLimited(await send(jsonRequest("POST", "/api/me/password", ana.cookie, body)), 900);
      expect((await bia.post("/api/me/password", body)).status).toBe(422);
    },
    SLOW_TEST_MS,
  );

  it(
    "a_trusted_device_signs_its_owner_in_past_the_email_ceiling_until_the_password_changes",
    async () => {
      await anotherUser("ana@example.com");
      await anotherUser("bia@example.com");
      const signedIn = await send(forwarded(signInRequest("ana@example.com", PASSWORD), "198.51.100.7"));
      expect(signedIn.statusCode).toBe(200);
      const anaDevice = deviceCookieOf(signedIn);
      const ana = createSession(app, sessionCookieOf(signedIn));
      const biaSignedIn = await send(forwarded(signInRequest("bia@example.com", PASSWORD), "198.51.100.8"));
      const biaDevice = deviceCookieOf(biaSignedIn);
      for (let ip = 1; ip <= 10; ip += 1) {
        for (let count = 0; count < 10; count += 1) {
          await send(forwarded(signInRequest("ana@example.com", "wrong horse"), `203.0.113.${ip}`));
        }
      }
      const owner = (device: string | undefined, password: string) => {
        const request = forwarded(signInRequest("ana@example.com", password), "198.51.100.9");
        return send(device === undefined ? request : withCookie(request, device));
      };

      expectRateLimited(await owner(undefined, PASSWORD), 900);
      expectRateLimited(await owner(biaDevice, PASSWORD), 900);
      const trusted = await owner(anaDevice, PASSWORD);
      expect(trusted.statusCode).toBe(200);
      expect(setCookies(trusted)).toHaveLength(1);

      const newPassword = { current_password: PASSWORD, new_password: "battery staple" };
      const changed = await send(jsonRequest("POST", "/api/me/password", ana.cookie, newPassword));
      expect(changed.statusCode).toBe(204);
      expectRateLimited(await owner(anaDevice, "battery staple"), 900);
      expect(setCookies(changed)).toHaveLength(1);
      expect((await owner(deviceCookieOf(changed), "battery staple")).statusCode).toBe(200);
      expect(await devicesOf("ana@example.com")).toBe(1);
      expect(await devicesOf("bia@example.com")).toBe(1);
    },
    SLOW_TEST_MS,
  );

  it("a_device_cookie_changes_nothing_for_an_unknown_email", async () => {
    await anotherUser("ana@example.com");
    const signedIn = await send(signInRequest("ana@example.com", PASSWORD));
    const device = deviceCookieOf(signedIn);

    const withDevice = await send(withCookie(signInRequest("nobody@example.com", PASSWORD), device));
    const without = await send(signInRequest("nobody@example.com", PASSWORD));

    // Node stamps one `Date` per second.
    const { date: _withDeviceDate, ...withDeviceHeaders } = withDevice.headers;
    const { date: _withoutDate, ...withoutHeaders } = without.headers;
    expect(withDevice.statusCode).toBe(401);
    expect(withDeviceHeaders).toEqual(withoutHeaders);
    expect(withDevice.json()).toEqual(without.json());
    const token = device.split("=")[1] ?? "";
    const { rows } = await db.execute<{ token_hash: Buffer }>(sql`SELECT token_hash FROM trusted_devices`);
    expect(rows.map(({ token_hash }) => token_hash)).toEqual([hashToken(token)]);
  });
});
