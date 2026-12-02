import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { jsonRequest, PASSWORD } from "../../../../../test/harness.ts";
import { addMonths, firstOf } from "../../../../shared/calendar/calendar.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import { CEILING, useTransactions } from "../../../transactions/__tests__/integration/helpers.ts";

const { db, send, anotherUser, signIn, opened, categoryId, spend, count, fillTo } = useTransactions();

describe("write budget", () => {
  it("a_script_past_the_write_budget_gets_429_while_reads_and_others_go_on", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    for (let write = 0; write < 119; write += 1) {
      const { status, body } = await ana.post("/api/me/tour-seen", {});
      expect(status, `${write}: ${JSON.stringify(body)}`).toBe(204);
    }
    expect((await ana.patch("/api/settings", {})).status).not.toBe(429);

    const refused = await send(jsonRequest("/api/transactions", ana.cookie, {}));

    expect(refused.statusCode).toBe(429);
    const retryAfter = Number(refused.headers["retry-after"]);
    expect(retryAfter >= 1 && retryAfter <= 60, String(retryAfter)).toBe(true);
    expect(refused.json<{ type: string }>().type).toBe("urn:soldi:error:rate-limited");
    expect((await ana.get("/api/settings")).status).toBe(200);
    expect((await ana.get("/api/auth/me")).status).toBe(200);
    expect((await bia.post("/api/me/tour-seen", {})).status).toBe(204);
  });

  it("sign_out_password_change_and_deletion_skip_the_spent_write_budget", async () => {
    const ana = await anotherUser("ana@example.com");
    const [otherStatus, other] = await signIn("ana@example.com", PASSWORD);
    expect(otherStatus).toBe(200);
    for (let write = 0; write < 120; write += 1) {
      await ana.post("/api/me/tour-seen", {});
    }
    expect((await ana.post("/api/me/tour-seen", {})).status).toBe(429);

    const signedOut = await other.post("/api/auth/sign-out", {});
    expect(signedOut.status, JSON.stringify(signedOut.body)).toBe(204);
    const changed = { current_password: PASSWORD, new_password: "new horse battery" };
    const passwordChanged = await ana.post("/api/me/password", changed);
    expect(passwordChanged.status, JSON.stringify(passwordChanged.body)).toBe(204);
    const signedOutEverywhere = await ana.post("/api/auth/sign-out-everywhere", {});
    expect(signedOutEverywhere.status, JSON.stringify(signedOutEverywhere.body)).toBe(204);
    const [againStatus, again] = await signIn("ana@example.com", "new horse battery");
    expect(againStatus).toBe(200);
    const deleted = await send({
      method: "DELETE",
      url: "/api/me",
      headers: { cookie: again.cookie ?? "" },
      payload: { password: "new horse battery" },
    });
    expect(deleted.statusCode).toBe(204);
  });
});

describe("entry ceiling", () => {
  it("d55_auto_pay_stops_at_the_ceiling_and_reads_still_answer", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const today = todaySaoPaulo();
    const rent = await ana.post("/api/bills", {
      name: "Aluguel",
      amount: "1500",
      due_day: 1,
      category_id: await categoryId(ana, "Aluguel"),
    });
    expect(rent.status, JSON.stringify(rent.body)).toBe(201);
    await fillTo(ana, await spend(ana, today, "10", "Mercado"), CEILING - 1);
    const since = addMonths(firstOf(today), -1);
    await db().execute(
      sql`UPDATE recurring_bills SET active_since = ${since}::date, auto_paid_through = ${since}::date - 1`,
    );

    const { status } = await ana.get(`/api/months/${today.slice(0, 7)}`);

    expect(status).toBe(200);
    expect(await count(ana, "all")).toBe(CEILING);
    const { rows } = await db().execute<{ through: string }>(
      sql`SELECT auto_paid_through::text AS through FROM recurring_bills`,
    );
    expect(rows[0]?.through).toBe(today);
  });
});
