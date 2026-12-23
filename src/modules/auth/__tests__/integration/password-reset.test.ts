import { sql } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  expectRateLimited,
  forwarded,
  jsonRequest,
  lineOf,
  PASSWORD,
  tokenIn,
  useApp,
} from "../../../../../test/harness.ts";
import { server } from "../../../../../test/msw.ts";
import { RESEND_URL, sentMessages } from "../../../../shared/mail/mail.ts";
import { hashToken } from "../../domain.ts";

const NEW_PASSWORD = "battery staple";

const resetRequest = (email: string) => jsonRequest("/api/auth/password-reset", undefined, { email });
const confirmRequest = (token: string, newPassword: string) =>
  jsonRequest("/api/auth/password-reset/confirm", undefined, { token, new_password: newPassword });

const expectInvalidLink = ({ status, body }: { status: number; body: Record<string, unknown> }) => {
  expect(status, JSON.stringify(body)).toBe(422);
  expect(body.type).toBe("urn:soldi:error:invalid-reset-link");
};

describe("password reset", () => {
  const harness = useApp();
  const { send, post, anotherUser, signIn } = harness;

  const requestReset = (email: string) => post("/api/auth/password-reset", { email });
  const confirm = (token: string, newPassword: string) =>
    post("/api/auth/password-reset/confirm", { token, new_password: newPassword });
  const sent = () => sentMessages(harness.mail());
  const firstToken = async () => tokenIn((await sent())[0]?.text ?? "");
  const count = async (query: ReturnType<typeof sql>): Promise<number> => {
    const { rows } = await harness.db().execute<{ count: number }>(query);
    return rows[0]?.count ?? -1;
  };
  const verifiedUsers = () => count(sql`SELECT count(*)::int AS count FROM users WHERE email_verified_at IS NOT NULL`);
  const fifteenMinutesPass = () =>
    harness
      .db()
      .execute(
        sql`UPDATE password_resets SET created_at = created_at - interval '15 minutes', expires_at = expires_at - interval '15 minutes'`,
      );
  const requestsFrom = async (email: string, from: string, times: number): Promise<number[]> => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < times; attempt += 1) {
      statuses.push((await send(forwarded(resetRequest(email), from))).statusCode);
    }
    return statuses;
  };
  const mailsTo = async (email: string) => (await sent()).filter((message) => message.to === email).length;

  it("an_unknown_and_a_real_email_get_the_same_202_and_only_the_real_one_gets_a_link", async () => {
    await anotherUser("ana@example.com");

    const unknown = await send(resetRequest("nobody@example.com"));
    const real = await send(resetRequest(" ANA@Example.com "));

    expect(unknown.statusCode).toBe(202);
    expect(real.statusCode).toBe(202);
    for (const name of ["content-type", "content-length"]) {
      expect(unknown.headers[name], name).toEqual(real.headers[name]);
    }
    expect(unknown.body).toBe("");
    expect(real.body).toBe("");
    const messages = await sent();
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message?.to).toBe("ana@example.com");
    expect(message?.subject).toBe("Redefinir sua senha do Soldi");
    const token = tokenIn(message?.text ?? "");
    expect(token).toHaveLength(43);
    const link = `http://localhost:8080/redefinir-senha#token=${token}`;
    expect(message?.text.startsWith("Olá, ana.")).toBe(true);
    expect(message?.text).toContain(link);
    expect(message?.html).toContain(`href="${link}"`);

    expect((await confirm(token, NEW_PASSWORD)).status).toBe(204);
    expectInvalidLink(await confirm(token, NEW_PASSWORD));
  });

  it("confirming_sets_the_password_ends_every_session_and_trusts_only_the_device_that_did_it", async () => {
    const ana = await anotherUser("ana@example.com");
    const [, anaPhone] = await signIn("ana@example.com", PASSWORD);
    await requestReset("ana@example.com");
    const token = await firstToken();

    const confirmed = await send(confirmRequest(token, NEW_PASSWORD));

    expect(confirmed.statusCode).toBe(204);
    expect(confirmed.body).toBe("");
    const device = /^soldi_device=([^;]+); .*HttpOnly/.exec(String(confirmed.headers["set-cookie"]))?.[1] ?? "";
    expect((await ana.get("/api/auth/me")).status).toBe(401);
    expect((await anaPhone.get("/api/auth/me")).status).toBe(401);
    const { rows } = await harness.db().execute<{ token_hash: Buffer }>(sql`SELECT token_hash FROM trusted_devices`);
    expect(rows.map((row) => row.token_hash)).toEqual([hashToken(device)]);
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(401);
    expect((await signIn("ana@example.com", NEW_PASSWORD))[0]).toBe(200);
  });

  it("confirming_a_reset_verifies_the_email", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();

    expect((await confirm(token, NEW_PASSWORD)).status).toBe(204);

    const [, ana] = await signIn("ana@example.com", NEW_PASSWORD);
    expect((await ana.get("/api/auth/me")).body.email_verified).toBe(true);
  });

  it("an_expired_link_is_refused", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();
    await harness.db().execute(sql`UPDATE password_resets SET expires_at = now() - interval '1 second'`);

    expectInvalidLink(await confirm(token, NEW_PASSWORD));
    expect((await signIn("ana@example.com", PASSWORD))[0]).toBe(200);
  });

  it("an_unknown_token_is_refused", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");

    expectInvalidLink(await confirm("not-a-token", NEW_PASSWORD));
    expect(await verifiedUsers()).toBe(0);
  });

  it("confirming_a_reset_voids_pending_verification_links", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    for (const user of [ana, bia]) {
      expect((await send(jsonRequest("/api/me/email-verification", user.cookie))).statusCode).toBe(202);
    }
    await sent();
    await requestReset("ana@example.com");
    const token = tokenIn((await sent()).at(-1)?.text ?? "");

    expect((await confirm(token, NEW_PASSWORD)).status).toBe(204);

    const { rows } = await harness
      .db()
      .execute<{ email: string }>(sql`SELECT u.email FROM email_verifications v JOIN users u ON u.id = v.user_id`);
    expect(rows.map((row) => row.email)).toEqual(["bia@example.com"]);
  });

  it("a_request_after_fifteen_minutes_replaces_the_first_link", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const first = await firstToken();
    await fifteenMinutesPass();
    await requestReset("ana@example.com");
    const messages = await sent();
    expect(messages).toHaveLength(2);
    const second = tokenIn(messages[1]?.text ?? "");
    expect(second).not.toBe(first);

    expectInvalidLink(await confirm(first, NEW_PASSWORD));
    expect((await confirm(second, NEW_PASSWORD)).status).toBe(204);
  });

  it("confirming_one_link_voids_every_other_pending_link_of_the_user", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const first = await firstToken();
    await harness
      .db()
      .execute(
        sql`INSERT INTO password_resets (user_id, token_hash) SELECT id, ${hashToken("second")} FROM users WHERE email = 'ana@example.com'`,
      );

    expect((await confirm(first, NEW_PASSWORD)).status).toBe(204);
    expectInvalidLink(await confirm("second", "another long one"));
  });

  it("concurrent_requests_leave_one_live_link", async () => {
    await anotherUser("ana@example.com");

    await Promise.all([
      requestReset("ana@example.com"),
      requestReset("ana@example.com"),
      requestReset("ana@example.com"),
    ]);
    expect(await sent()).toHaveLength(1);

    expect(await count(sql`SELECT count(*)::int AS count FROM password_resets`)).toBe(1);
  });

  it("the_link_is_stored_only_as_its_hash", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();

    const { rows } = await harness.db().execute<{ token_hash: Buffer }>(sql`SELECT token_hash FROM password_resets`);

    expect(rows.map((row) => row.token_hash)).toEqual([hashToken(token)]);
    expect(rows[0]?.token_hash).not.toEqual(Buffer.from(token));
  });

  it("a_short_new_password_is_refused_and_the_link_still_works", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();

    const { status, body } = await confirm(token, "short");

    expect(status).toBe(422);
    expect(body.errors).toMatchObject([{ field: "password" }]);
    expect(await verifiedUsers()).toBe(0);
    expect((await confirm(token, NEW_PASSWORD)).status).toBe(204);
  });

  it("another_users_link_and_sessions_are_untouched", async () => {
    await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await requestReset("ana@example.com");
    await requestReset("bia@example.com");
    const messages = await sent();
    const tokenFor = (email: string) => tokenIn(messages.find((message) => message.to === email)?.text ?? "");

    expect((await confirm(tokenFor("ana@example.com"), NEW_PASSWORD)).status).toBe(204);

    expect((await bia.get("/api/auth/me")).status).toBe(200);
    expect((await signIn("bia@example.com", PASSWORD))[0]).toBe(200);
    expect((await confirm(tokenFor("bia@example.com"), NEW_PASSWORD)).status).toBe(204);
  });

  it("a_request_within_fifteen_minutes_mails_nothing_and_keeps_the_pending_link", async () => {
    await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();

    const again = await send(resetRequest("ana@example.com"));
    const unknown = await send(resetRequest("nobody@example.com"));

    expect(again.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(202);
    expect(again.headers).toEqual(unknown.headers);
    expect(again.body).toBe(unknown.body);
    expect(await sent()).toHaveLength(1);
    expect((await confirm(token, NEW_PASSWORD)).status).toBe(204);
  });

  it("an_account_gets_at_most_four_reset_mails_an_hour", async () => {
    await anotherUser("ana@example.com");
    let accepted = 0;
    for (let quarter = 0; quarter < 4; quarter += 1) {
      for (let ip = 1; ip <= 2; ip += 1) {
        const statuses = await requestsFrom("ana@example.com", `203.0.113.${quarter * 2 + ip}`, 1);
        if (statuses.join() === "202") accepted += 1;
      }
      expect(await sent(), String(quarter)).toHaveLength(quarter + 1);
      if (quarter < 3) await fifteenMinutesPass();
    }

    expect(accepted).toBe(8);
  });

  it("others_spend_only_their_own_reset_budget_for_an_email_whether_or_not_it_exists", async () => {
    await anotherUser("ana@example.com");
    await anotherUser("bia@example.com");
    const expected = [202, 202, 202, 429];

    expect(await requestsFrom(" ANA@example.com", "203.0.113.1", 4)).toEqual(expected);
    expect(await requestsFrom("nobody@example.com", "203.0.113.1", 4)).toEqual(expected);
    expectRateLimited(await send(forwarded(resetRequest("ana@example.com"), "203.0.113.1")), 3600);

    expect(await requestsFrom("ana@example.com", "198.51.100.7", 1)).toEqual([202]);
    expect(await requestsFrom("bia@example.com", "203.0.113.1", 1)).toEqual([202]);
    expect([await mailsTo("ana@example.com"), await mailsTo("bia@example.com")]).toEqual([1, 1]);
  });

  it("one_email_gets_at_most_ten_reset_requests_an_hour_whether_or_not_it_exists", async () => {
    await anotherUser("ana@example.com");
    await anotherUser("bia@example.com");
    const spread = async (email: string) => {
      const statuses: number[] = [];
      for (let ip = 1; ip <= 3; ip += 1) statuses.push(...(await requestsFrom(email, `203.0.113.${ip}`, 3)));
      statuses.push(...(await requestsFrom(email, "203.0.113.4", 2)));
      return statuses;
    };
    const expected = [...Array<number>(10).fill(202), 429];

    expect(await spread("ana@example.com")).toEqual(expected);
    expect(await spread("nobody@example.com")).toEqual(expected);
    expectRateLimited(await send(forwarded(resetRequest("ana@example.com"), "198.51.100.7")), 3600);

    expect(await requestsFrom("bia@example.com", "198.51.100.7", 1)).toEqual([202]);
    expect([await mailsTo("ana@example.com"), await mailsTo("bia@example.com")]).toEqual([1, 1]);
  });

  it("the_eleventh_request_from_one_ip_is_limited", async () => {
    for (let user = 0; user < 10; user += 1) {
      expect((await send(forwarded(resetRequest(`u${user}@example.com`), "203.0.113.1"))).statusCode).toBe(202);
    }

    expectRateLimited(await send(forwarded(resetRequest("u10@example.com"), "203.0.113.1")), 3600);
    expect((await send(forwarded(resetRequest("u10@example.com"), "203.0.113.2"))).statusCode).toBe(202);
  });

  it("an_email_over_254_bytes_is_a_422_and_a_malformed_short_one_a_202", async () => {
    const long = `${"a".repeat(243)}@example.com`;

    const { status, body } = await requestReset(long);

    expect(status).toBe(422);
    expect(body.errors).toMatchObject([{ field: "email" }]);
    for (const malformed of ["not an email", "nul\0@example.com"]) {
      expect((await requestReset(malformed)).status).toBe(202);
    }
    expect(await sent()).toEqual([]);
  });

  it("the_twenty_first_confirm_from_one_ip_is_limited", async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await send(forwarded(confirmRequest("guess", NEW_PASSWORD), "203.0.113.1"));
      expect(response.statusCode, String(attempt)).toBe(422);
    }

    expectRateLimited(await send(forwarded(confirmRequest("guess", NEW_PASSWORD), "203.0.113.1")), 3600);
  });

  it("changing_the_password_in_the_account_voids_pending_links", async () => {
    const ana = await anotherUser("ana@example.com");
    await requestReset("ana@example.com");
    const token = await firstToken();

    const { status } = await ana.post("/api/me/password", { current_password: PASSWORD, new_password: NEW_PASSWORD });
    expect(status).toBe(204);

    expectInvalidLink(await confirm(token, "another long one"));
  });

  it("a_failed_delivery_is_logged_as_an_error_without_the_address", async () => {
    server.use(http.post(RESEND_URL, () => new HttpResponse(null, { status: 500 })));
    const lines: string[] = [];
    const app = await harness.buildWith({ kind: "resend", apiKey: "re_key", from: "Soldi <a@b.c>" }, lines);
    try {
      await anotherUser("ana@example.com", app);

      const response = await send(resetRequest("ana@example.com"), app);

      expect(response.statusCode).toBe(202);
      const line = await lineOf(lines, "password reset request failed");
      expect(line).toContain('"level":50');
      expect(JSON.parse(line).msg).toBe("password reset request failed error=internal error: mail");
      const cause = await lineOf(lines, "internal error cause");
      expect(cause).toContain('"level":40');
      expect(cause).toContain('"category":"mail"');
      expect(line).not.toContain("@");
    } finally {
      await app.close();
    }
  });
});
