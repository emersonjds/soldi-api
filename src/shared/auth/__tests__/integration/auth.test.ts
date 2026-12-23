import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import { buildApp } from "../../../../app.ts";
import { createLimiter, type Limiter } from "../../../limits/limits.ts";
import { currentUser } from "../../auth.ts";

// What the Rust server writes: an argon2id PHC string with `Argon2::default()` ("correct horse"), and a session
// row whose token_hash is the SHA-256 of the cookie token, here computed by PostgreSQL rather than Node.
const RUST_PHC_FIXTURE =
  "$argon2id$v=19$m=19456,t=2,p=1$c29sZGktcnVzdC1maXh0dQ$bu3c+nlckPihuEJg4Ip1ZbHSOn2Hk+WgeCVsrslyMRM";
const TOKEN = "9c1e4b7a2d5f8c0e3b6a9d2f5c8e1b4a7d0c3f6e9b2a5d8c1f4e7b0a3d6c9f2e";

describe("current user", () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let limiter: Limiter;
  let userId: string;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
    const { db } = testDatabase;
    app = await buildApp({ db, version: "test" });
    const probe = async (request: Parameters<typeof currentUser>[0]) => currentUser(request, db, limiter);
    app.get("/api/probe", probe);
    app.post("/api/probe", probe);
    const { rows } = await db.execute<{ id: string }>(
      sql`INSERT INTO users (email, name, password_hash) VALUES ('ana@example.com', 'Ana', ${RUST_PHC_FIXTURE})
          RETURNING id`,
    );
    userId = rows[0]?.id ?? "";
    await db.execute(
      sql`INSERT INTO sessions (user_id, token_hash, expires_at)
          VALUES (${userId}, sha256(convert_to(${TOKEN}, 'UTF8')), now() + interval '30 days')`,
    );
  });

  afterAll(async () => {
    await app.close();
    await testDatabase.drop();
  });

  beforeEach(() => {
    limiter = createLimiter();
  });

  const signedIn = { cookie: `__Host-soldi_session=${TOKEN}` };

  it("a_request_without_a_live_session_is_a_401_problem", async () => {
    for (const headers of [{}, { cookie: "__Host-soldi_session=unknown" }]) {
      const response = await app.inject({ method: "GET", url: "/api/probe", headers });
      expect(response.statusCode).toBe(401);
      expect(response.headers["content-type"]).toBe("application/problem+json");
      expect(response.json()).toMatchObject({ type: "urn:soldi:error:unauthorized", status: 401 });
    }
  });

  it("a_session_row_written_like_the_rust_server_signs_the_caller_in", async () => {
    for (const cookie of [signedIn.cookie, `soldi_session=${TOKEN}`]) {
      const response = await app.inject({ method: "GET", url: "/api/probe", headers: { cookie } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ id: userId, sessionId: expect.any(String) });
    }
  });

  it("writes_spend_the_write_budget_and_recovery_writes_do_not", async () => {
    for (let write = 0; write < 120; write += 1) {
      const response = await app.inject({ method: "POST", url: "/api/probe?attempt=1", headers: signedIn });
      expect(response.statusCode).toBe(200);
    }

    const refused = await app.inject({ method: "POST", url: "/api/probe", headers: signedIn });
    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBeDefined();
    const read = await app.inject({ method: "GET", url: "/api/probe", headers: signedIn });
    expect(read.statusCode).toBe(200);
  });

  it("the_601st_read_in_a_minute_is_a_429_and_writes_go_on", async () => {
    for (let read = 0; read < 600; read += 1) {
      const response = await app.inject({ method: read % 2 ? "HEAD" : "GET", url: "/api/probe", headers: signedIn });
      expect(response.statusCode, String(read)).toBe(200);
    }

    const refused = await app.inject({ method: "GET", url: "/api/probe", headers: signedIn });

    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(refused.json()).toMatchObject({ type: "urn:soldi:error:rate-limited", status: 429 });
    expect((await app.inject({ method: "POST", url: "/api/probe", headers: signedIn })).statusCode).toBe(200);
  });

  it("cross_site_writes_are_forbidden_before_any_handler", async () => {
    const forbidden = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example" }];
    for (const headers of forbidden) {
      const response = await app.inject({ method: "POST", url: "/api/probe", headers: { ...signedIn, ...headers } });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ type: "urn:soldi:error:forbidden", status: 403 });
    }

    const read = await app.inject({ method: "GET", url: "/api/probe", headers: { "sec-fetch-site": "cross-site" } });
    expect(read.statusCode).toBe(401);
    const sameOrigin = await app.inject({
      method: "POST",
      url: "/api/probe",
      headers: { ...signedIn, origin: "http://soldi.app", host: "soldi.app" },
    });
    expect(sameOrigin.statusCode).toBe(200);
  });
});
