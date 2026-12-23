import { sql } from "drizzle-orm";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";

import {
  bodyOf,
  expectRateLimited,
  forwarded,
  jsonRequest,
  lineOf,
  PASSWORD,
  type Session,
  tokenIn,
  useApp,
} from "../../../../../test/harness.ts";
import { server } from "../../../../../test/msw.ts";
import { RESEND_URL, sentMessages } from "../../../../shared/mail/mail.ts";
import { hashToken } from "../../domain.ts";

const REQUEST = "/api/me/email-verification";
const CONFIRM = "/api/auth/email-verification/confirm";

const verificationRequest = (user: Session | undefined) => jsonRequest(REQUEST, user?.cookie);
const confirmRequest = (token: string) => jsonRequest(CONFIRM, undefined, { token });

const expectInvalidLink = ({ status, body }: { status: number; body: Record<string, unknown> }) => {
  expect(status, JSON.stringify(body)).toBe(422);
  expect(body.type).toBe("urn:soldi:error:invalid-verification-link");
};

describe("email verification", () => {
  const harness = useApp();
  const { send, post, anotherUser } = harness;

  const request = async (user?: Session) => {
    const response = await send(verificationRequest(user));
    return { status: response.statusCode, body: bodyOf(response) as Record<string, unknown> };
  };
  const confirm = (token: string) => post(CONFIRM, { token });
  const sent = () => sentMessages(harness.mail());
  const tokenFor = async (email: string) => tokenIn((await sent()).find((message) => message.to === email)?.text ?? "");
  const verified = async (user: Session) => {
    const { status, body } = await user.get("/api/auth/me");
    expect(status, JSON.stringify(body)).toBe(200);
    return body.email_verified;
  };

  const signUp = async () => {
    const response = await send(
      jsonRequest("/api/auth/sign-up", undefined, { email: "ana@example.com", password: PASSWORD }),
    );
    expect(response.statusCode).toBe(201);
    return String(response.headers["set-cookie"]).split(";")[0] ?? "";
  };

  it("a_request_mails_a_fragment_link_and_confirming_it_verifies_the_email_once", async () => {
    const ana = await anotherUser("ana@example.com");
    expect(await verified(ana)).toBe(false);

    const { status, body } = await request(ana);

    expect(status).toBe(202);
    expect(body).toBeNull();
    const messages = await sent();
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message?.to).toBe("ana@example.com");
    expect(message?.subject).toBe("Confirme seu e-mail no Soldi");
    const token = tokenIn(message?.text ?? "");
    expect(token).toHaveLength(43);
    const link = `http://localhost:8080/verificar-email#token=${token}`;
    expect(message?.text.startsWith("Olá!\n")).toBe(true);
    expect(message?.text).toContain(link);
    expect(message?.html).toContain(`href="${link}"`);

    const { rows } = await harness
      .db()
      .execute<{ token_hash: Buffer; lasts_a_day: boolean }>(
        sql`SELECT token_hash, expires_at - created_at = interval '24 hours' AS lasts_a_day FROM email_verifications`,
      );
    expect(rows.map((row) => row.token_hash)).toEqual([hashToken(token)]);
    expect(rows[0]?.token_hash).toHaveLength(32);
    expect(rows[0]?.lasts_a_day).toBe(true);

    const response = await send(confirmRequest(token));
    expect(response.statusCode).toBe(204);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(await verified(ana)).toBe(true);

    const again = await confirm(token);
    expectInvalidLink(again);
    expect(again.body.detail).toBe("Este link de verificação é inválido ou expirou.");
  });

  it("sign_up_mails_one_welcome_whose_link_verifies_the_email", async () => {
    const response = await send(
      jsonRequest("/api/auth/sign-up", undefined, { email: "ana@example.com", password: PASSWORD }),
    );

    expect(response.statusCode).toBe(201);
    const messages = await sent();
    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message?.to).toBe("ana@example.com");
    expect(message?.subject).toBe("Sua conta no Soldi foi criada");
    const token = tokenIn(message?.text ?? "");
    expect(token).toHaveLength(43);
    const link = `http://localhost:8080/verificar-email#token=${token}`;
    expect(message?.text).toContain(link);
    expect(message?.html).toContain(`href="${link}"`);

    expect((await confirm(token)).status).toBe(204);
    const { rows } = await harness
      .db()
      .execute<{ verified: boolean }>(sql`SELECT email_verified_at IS NOT NULL AS verified FROM users`);
    expect(rows).toEqual([{ verified: true }]);
  });

  it("a_failed_welcome_still_signs_up_and_is_reported_without_the_address", async () => {
    server.use(http.post(RESEND_URL, () => new HttpResponse(null, { status: 500 })));
    const lines: string[] = [];
    const app = await harness.buildWith({ kind: "resend", apiKey: "re_key", from: "Soldi <a@b.c>" }, lines);
    try {
      const response = await send(
        jsonRequest("/api/auth/sign-up", undefined, { email: "ana@example.com", password: PASSWORD }),
        app,
      );

      expect(response.statusCode).toBe(201);
      const line = await lineOf(lines, "welcome email failed");
      expect(line).toContain('"level":50');
      expect(JSON.parse(line).msg).toBe("welcome email failed error=internal error: mail");
      expect(line).not.toContain("@");
    } finally {
      await app.close();
    }
  });

  it("an_expired_link_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");
    await request(ana);
    const token = await tokenFor("ana@example.com");
    await harness.db().execute(sql`UPDATE email_verifications SET expires_at = now() - interval '1 second'`);

    expectInvalidLink(await confirm(token));
    expect(await verified(ana)).toBe(false);
  });

  it("an_unknown_token_is_refused", async () => {
    expectInvalidLink(await confirm("not-a-token"));
  });

  it("a_second_request_voids_the_first_link", async () => {
    const ana = await anotherUser("ana@example.com");
    await request(ana);
    const first = await tokenFor("ana@example.com");
    await request(ana);
    const messages = await sent();
    expect(messages).toHaveLength(2);
    const second = tokenIn(messages[1]?.text ?? "");
    expect(second).not.toBe(first);

    expectInvalidLink(await confirm(first));
    expect((await confirm(second)).status).toBe(204);
  });

  it("concurrent_requests_leave_one_live_link", async () => {
    const ana = await anotherUser("ana@example.com");

    await Promise.all([request(ana), request(ana)]);
    expect(await sent()).toHaveLength(2);

    const { rows } = await harness
      .db()
      .execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM email_verifications`);
    expect(rows[0]?.count).toBe(1);
  });

  it("an_already_verified_email_is_a_422_and_gets_no_mail", async () => {
    const ana = await anotherUser("ana@example.com");
    await request(ana);
    expect((await confirm(await tokenFor("ana@example.com"))).status).toBe(204);

    const { status, body } = await request(ana);

    expect(status, JSON.stringify(body)).toBe(422);
    expect(body.type).toBe("urn:soldi:error:email-already-verified");
    expect(body.detail).toBe("Este e-mail já foi verificado.");
    expect(await sent()).toHaveLength(1);
  });

  it("the_fourth_request_of_one_user_within_an_hour_is_limited", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    for (let attempt = 0; attempt < 3; attempt += 1) expect((await request(ana)).status).toBe(202);

    expectRateLimited(await send(verificationRequest(ana)), 3600);
    expect((await request(bia)).status).toBe(202);
  });

  it("an_address_gets_four_mails_an_hour_however_often_it_signs_up_again", async () => {
    for (let account = 0; account < 5; account += 1) {
      const left = await send({ ...jsonRequest("/api/me", await signUp(), { password: PASSWORD }), method: "DELETE" });
      expect(left.statusCode, String(account)).toBe(204);
    }

    expect(await sent()).toHaveLength(4);
  });

  it("the_sign_up_mail_and_three_resends_all_arrive", async () => {
    const cookie = await signUp();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await send(jsonRequest(REQUEST, cookie))).statusCode, String(attempt)).toBe(202);
    }

    expect(await sent()).toHaveLength(4);
  });

  it("a_resend_past_the_address_budget_is_limited_and_keeps_the_last_link", async () => {
    await send({ ...jsonRequest("/api/me", await signUp(), { password: PASSWORD }), method: "DELETE" });
    const cookie = await signUp();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect((await send(jsonRequest(REQUEST, cookie))).statusCode, String(attempt)).toBe(202);
      await sent();
    }

    expectRateLimited(await send(jsonRequest(REQUEST, cookie)), 3600);

    const messages = await sent();
    expect(messages).toHaveLength(4);
    expect((await confirm(tokenIn(messages[3]?.text ?? ""))).status).toBe(204);
  });

  it("the_eleventh_request_from_one_ip_is_limited_before_the_user_budget", async () => {
    const users: Session[] = [];
    for (let user = 0; user < 4; user += 1) users.push(await anotherUser(`u${user}@example.com`));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await send(forwarded(verificationRequest(users[Math.floor(attempt / 3)]), "203.0.113.1"));
      expect(response.statusCode, String(attempt)).toBe(202);
    }

    const last = users[3];
    expectRateLimited(await send(forwarded(verificationRequest(last), "203.0.113.1")), 3600);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await send(forwarded(verificationRequest(last), "203.0.113.2"));
      expect(response.statusCode, String(attempt)).toBe(202);
    }
  });

  it("the_twenty_first_confirm_from_one_ip_is_limited", async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const response = await send(forwarded(confirmRequest("guess"), "203.0.113.1"));
      expect(response.statusCode, String(attempt)).toBe(422);
    }

    expectRateLimited(await send(forwarded(confirmRequest("guess"), "203.0.113.1")), 3600);
    expect((await send(forwarded(confirmRequest("guess"), "203.0.113.2"))).statusCode).toBe(422);
  });

  it("another_users_token_verifies_only_that_user", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await request(ana);
    await request(bia);

    expect((await confirm(await tokenFor("bia@example.com"))).status).toBe(204);

    expect(await verified(bia)).toBe(true);
    expect(await verified(ana)).toBe(false);
    expect((await confirm(await tokenFor("ana@example.com"))).status).toBe(204);
    expect(await verified(ana)).toBe(true);
  });

  it("a_request_needs_a_session", async () => {
    expect((await request()).status).toBe(401);
    expect(await sent()).toEqual([]);
  });

  it("a_failed_delivery_is_logged_as_an_error_without_the_address", async () => {
    server.use(http.post(RESEND_URL, () => new HttpResponse(null, { status: 500 })));
    const lines: string[] = [];
    const app = await harness.buildWith({ kind: "resend", apiKey: "re_key", from: "Soldi <a@b.c>" }, lines);
    try {
      const ana = await anotherUser("ana@example.com", app);

      const response = await send(verificationRequest(ana), app);

      expect(response.statusCode).toBe(202);
      const line = await lineOf(lines, "email verification request failed");
      expect(line).toContain('"level":50');
      expect(JSON.parse(line).msg).toBe("email verification request failed error=internal error: mail");
      const cause = await lineOf(lines, "internal error cause");
      expect(cause).toContain('"level":40');
      expect(cause).toContain('"category":"mail"');
      expect(line).not.toContain("@");
    } finally {
      await app.close();
    }
  });
});
