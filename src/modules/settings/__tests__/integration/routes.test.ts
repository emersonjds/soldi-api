import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type Session, useApp } from "../../../../../test/harness.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";

const { db, send, anotherUser } = useApp();

const SUGGESTION = "/api/settings/daily-estimate-suggestion";

/** `YYYY-MM-DD` arithmetic in UTC, independent of the slice's own helpers. */
const isoDay = (date: Date): string => date.toISOString().slice(0, 10);
const partsOf = (day: string): [number, number, number] => {
  const [year = 0, month = 0, date = 0] = day.split("-").map(Number);
  return [year, month, date];
};
const firstOf = (day: string): string => `${day.slice(0, 8)}01`;
const monthsBefore = (first: string, months: number): string => {
  const [year, month] = partsOf(first);
  return isoDay(new Date(Date.UTC(year, month - 1 - months, 1)));
};
const daysBefore = (day: string, days: number): string => {
  const [year, month, date] = partsOf(day);
  return isoDay(new Date(Date.UTC(year, month - 1, date - days)));
};
const daysFrom = (from: string, to: string): number =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;

const anonymous = (method: "GET" | "PATCH", url: string) =>
  send({ method, url, ...(method === "PATCH" && { payload: {} }) });

const openAt = async (user: Session, balance: string, date: string) => {
  const { status, body } = await user.patch("/api/settings", { opening_balance: balance, opening_date: date });
  expect(status, JSON.stringify(body)).toBe(200);
};

const categoryId = async (email: string, name: string): Promise<string> => {
  const { rows } = await db().execute<{ id: string }>(sql`
    SELECT c.id FROM categories c JOIN users u ON u.id = c.user_id
    WHERE u.email = ${email} AND c.name = ${name} AND c.archived_at IS NULL`);
  const [row] = rows;
  if (row === undefined) throw new Error(`no category ${name}`);
  return row.id;
};

const log = async (
  email: string,
  date: string,
  kind: string,
  amount: string,
  category: string,
  links: { cardId?: string } = {},
) => {
  const id = await categoryId(email, category);
  await db().execute(sql`
    INSERT INTO transactions (user_id, date, amount, kind, category_id, card_id)
    SELECT id, ${date}::date, ${amount}::numeric, ${kind}, ${id}::uuid, ${links.cardId ?? null}::uuid
    FROM users WHERE email = ${email}`);
};

const insertBill = async (
  email: string,
  bill: { name: string; amount: string | null; dueDay: number; closingDay: number | null; category: string },
): Promise<string> => {
  const category = await categoryId(email, bill.category);
  const { rows } = await db().execute<{ id: string }>(sql`
    INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, closing_day)
    SELECT id, ${category}::uuid, ${bill.name}, ${bill.amount}::numeric, ${bill.dueDay}, ${bill.closingDay}
    FROM users WHERE email = ${email} RETURNING id`);
  return String(rows[0]?.id);
};

describe("settings routes", () => {
  it("sign_up_creates_the_spreadsheet_defaults", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get("/api/settings");

    expect(status).toBe(200);
    expect(body).toEqual({
      opening_balance: "0.00",
      opening_date: todaySaoPaulo(),
      tier_red: "-500.00",
      tier_zero: "0.00",
      tier_yellow: "1000.00",
      tier_green: "2000.00",
      currency: "BRL",
      savings_target_pct: null,
      daily_estimate: null,
      daily_estimate_on: false,
    });
  });

  it("r_v_one_patch_saves_the_daily_estimate_and_turns_it_on", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");

    const saved = await ana.patch("/api/settings", { daily_estimate: "50", daily_estimate_on: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.daily_estimate).toBe("50.00");
    expect(saved.body.daily_estimate_on).toBe(true);

    const other = await bia.patch("/api/settings", { daily_estimate: "10.00", daily_estimate_on: true });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect((await ana.get("/api/settings")).body).toEqual(saved.body);

    const off = (await ana.patch("/api/settings", { daily_estimate_on: false })).body;
    expect(off.daily_estimate).toBe("50.00");
    expect(off.daily_estimate_on).toBe(false);
    const cleared = (await bia.patch("/api/settings", { daily_estimate: null })).body;
    expect(cleared.daily_estimate).toBeNull();
    expect(cleared.daily_estimate_on).toBe(false);
  });

  it("r_v_refuses_a_daily_estimate_out_of_range_or_on_without_one", async () => {
    const user = await anotherUser("ana@example.com");

    for (const value of ["0", "0.00", "-5.00", "0.001", "50.005", "10000.01", 50]) {
      const { status, body } = await user.patch("/api/settings", { daily_estimate: value });
      expect(status, String(value)).toBe(422);
      expect(body.type, String(value)).toBe("urn:soldi:error:validation");
      expect(body.errors, String(value)).toMatchObject([{ field: "daily_estimate" }]);
    }

    const onAlone = await user.patch("/api/settings", { daily_estimate_on: true });
    expect(onAlone.status).toBe(422);
    expect(onAlone.body.errors).toMatchObject([{ field: "daily_estimate_on" }]);

    const settings = (await user.get("/api/settings")).body;
    expect(settings.daily_estimate).toBeNull();
    expect(settings.daily_estimate_on).toBe(false);
  });

  it("patch_changes_only_the_given_fields", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.patch("/api/settings", {
      opening_balance: "-120.5",
      opening_date: "2026-01-01",
      tier_green: "2500",
    });

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.opening_balance).toBe("-120.50");
    expect(body.opening_date).toBe("2026-01-01");
    expect(body.tier_green).toBe("2500.00");
    expect(body.tier_yellow).toBe("1000.00");
    expect((await user.get("/api/settings")).body).toEqual(body);
  });

  it("reads_answer_while_a_write_holds_the_settings_and_a_patch_waits_for_it", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-01");
    const writer = await db().$client.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT 1 FROM settings FOR UPDATE");

      for (const url of [
        "/api/settings",
        SUGGESTION,
        "/api/months/2026-11",
        "/api/months?from=2026-11&to=2026-12",
        "/api/forecast",
        "/api/cofrinhos",
      ]) {
        const answer = await Promise.race([user.get(url), new Promise((resolve) => setTimeout(resolve, 1000))]);
        expect(answer, url).toMatchObject({ status: 200 });
      }
      const patch = user.patch("/api/settings", { tier_green: "2500" });
      const first = await Promise.race([
        patch.then(() => "patched"),
        new Promise((resolve) => setTimeout(resolve, 200)),
      ]);
      expect(first).toBeUndefined();
      await writer.query("COMMIT");
      expect((await patch).status).toBe(200);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });

  it("the_opening_date_stays_from_2000_to_2100_and_a_stored_older_one_still_reads", async () => {
    const user = await anotherUser("ana@example.com");

    for (const date of ["0001-01-01", "1999-12-31", "2101-01-01", "9999-12-31"]) {
      const { status, body } = await user.patch("/api/settings", { opening_date: date });
      expect(status, date).toBe(422);
      expect(body.errors, date).toMatchObject([{ field: "opening_date" }]);
    }
    await openAt(user, "0", "2100-12-31");
    await openAt(user, "0", "2000-01-01");

    await db().execute(sql`UPDATE settings SET opening_date = '0001-01-01'`);
    const stored = await user.get("/api/settings");
    expect(stored.status).toBe(200);
    expect(stored.body.opening_date).toBe("0001-01-01");
    expect((await user.get("/api/forecast")).status).toBe(200);
    expect((await user.patch("/api/settings", { tier_green: "2500" })).status).toBe(200);
  });

  it("patch_refuses_unordered_tiers_and_numbers_for_money", async () => {
    const user = await anotherUser("ana@example.com");

    const unordered = await user.patch("/api/settings", { tier_yellow: "-1000" });
    expect(unordered.status).toBe(422);
    expect(unordered.body.errors).toMatchObject([{ field: "tier_yellow" }]);

    const number = await user.patch("/api/settings", { opening_balance: 10.1 });
    expect(number.status).toBe(422);
    expect(number.body.errors).toMatchObject([{ field: "opening_balance" }]);

    const unknown = await user.patch("/api/settings", { savings_goal_pct: 15 });
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors).toMatchObject([{ field: "savings_goal_pct" }]);
    expect((await user.get("/api/savings?year=2026")).status).toBe(404);

    expect((await user.get("/api/settings")).body.tier_yellow).toBe("1000.00");
  });

  it("patch_switches_the_currency_among_the_four_codes", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.patch("/api/settings", { currency: "USD" });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.currency).toBe("USD");
    expect(body.tier_green).toBe("2000.00");
    expect((await user.get("/api/settings")).body.currency).toBe("USD");

    for (const code of ["JPY", "usd", ""]) {
      const refused = await user.patch("/api/settings", { currency: code });
      expect(refused.status, code).toBe(422);
      expect(refused.body.errors, code).toMatchObject([{ field: "currency" }]);
    }
    expect((await user.get("/api/settings")).body.currency).toBe("USD");
  });

  it("settings_need_a_session", async () => {
    expect((await anonymous("GET", "/api/settings")).statusCode).toBe(401);
    expect((await anonymous("PATCH", "/api/settings")).statusCode).toBe(401);
  });

  it("p5_the_savings_target_is_a_percent_above_0_up_to_100", async () => {
    const user = await anotherUser("ana@example.com");

    const twenty = await user.patch("/api/settings", { savings_target_pct: "20" });
    expect(twenty.status, JSON.stringify(twenty.body)).toBe(200);
    expect(twenty.body.savings_target_pct).toBe("20.00");
    const full = (await user.patch("/api/settings", { savings_target_pct: "100" })).body;
    expect(full.savings_target_pct).toBe("100.00");
    const other = await user.patch("/api/settings", { tier_green: "2500" });
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect(other.body.savings_target_pct).toBe("100.00");

    for (const pct of ["0", "100.01", "12.345", "-1", -1]) {
      const { status, body } = await user.patch("/api/settings", { savings_target_pct: pct });
      expect(status, String(pct)).toBe(422);
      expect(body.errors, String(pct)).toMatchObject([{ field: "savings_target_pct" }]);
    }
    expect((await user.get("/api/settings")).body.savings_target_pct).toBe("100.00");

    const cleared = (await user.patch("/api/settings", { savings_target_pct: null })).body;
    expect(cleared.savings_target_pct).toBeNull();
  });

  it("r_s_the_suggestion_is_last_months_cash_diario_per_day", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const cia = await anotherUser("cia@example.com");
    const today = todaySaoPaulo();
    const first = firstOf(today);
    const to = daysBefore(first, 1);
    const from = daysBefore(to, 29);
    for (const user of [ana, bia]) await openAt(user, "0", from);
    const windowStart = monthsBefore(first, 3);
    await openAt(cia, "0", monthsBefore(first, 5));
    await log("cia@example.com", monthsBefore(first, 4), "daily", "5000.00", "Mercado");
    await log("cia@example.com", windowStart, "daily", `${daysFrom(windowStart, to) * 10}.00`, "Mercado");
    await log("ana@example.com", from, "daily", "100.00", "Mercado");
    await log("ana@example.com", to, "daily", "200.00", "Mercado");
    await log("ana@example.com", to, "income", "1000.00", "Salário");
    await log("ana@example.com", to, "bill", "5000.00", "Aluguel");
    await log("ana@example.com", today, "daily", "50.00", "Mercado");
    const card = await insertBill("ana@example.com", {
      name: "Nubank",
      amount: null,
      dueDay: 10,
      closingDay: 3,
      category: "Cartão",
    });
    await log("ana@example.com", from, "daily", "900.00", "Mercado", { cardId: card });
    const bill = await insertBill("ana@example.com", {
      name: "Luz",
      amount: "120.00",
      dueDay: 5,
      closingDay: null,
      category: "Luz",
    });
    await log("ana@example.com", to, "daily", "300", "Mercado", { cardId: bill });
    await log("bia@example.com", from, "daily", "700.00", "Mercado");

    const { status, body } = await ana.get(SUGGESTION);

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({ amount: "20.00", from, to });
    await db().execute(sql`UPDATE recurring_bills SET archived_at = now() WHERE id = ${card}::uuid`);
    expect((await ana.get(SUGGESTION)).body).toEqual(body);
    expect((await bia.get(SUGGESTION)).body.amount).toBe("23.33");
    expect((await cia.get(SUGGESTION)).body).toEqual({ amount: "10.00", from: windowStart, to });
  });

  it("r_s_a_fresh_user_gets_no_suggestion_and_it_needs_a_session", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get(SUGGESTION);

    expect(status).toBe(200);
    expect(body).toBeNull();
    expect((await anonymous("GET", SUGGESTION)).statusCode).toBe(401);
  });

  it("d58_a_later_opening_date_that_drops_a_spent_deposit_changes_nothing", async () => {
    const email = "ana@example.com";
    const user = await anotherUser(email);
    const lastMonth = monthsBefore(firstOf(todaySaoPaulo()), 1);
    await openAt(user, "0", lastMonth);
    await db().execute(sql`
      INSERT INTO categories (user_id, name, kind, icon, color, parent_id)
      SELECT user_id, 'Reserva', 'bill', icon, color, id FROM categories
      WHERE user_id = (SELECT id FROM users WHERE email = ${email}) AND name = 'Economia'`);
    const reserva = await categoryId(email, "Reserva");
    const day = (date: number) => `${lastMonth.slice(0, 8)}${String(date).padStart(2, "0")}`;
    await log(email, day(3), "bill", "500", "Reserva");
    const resgate = await user.post(`/api/cofrinhos/${reserva}/withdraw`, { date: day(20), amount: "500" });
    expect(resgate.status, JSON.stringify(resgate.body)).toBe(201);

    const { status, body } = await user.patch("/api/settings", { opening_date: day(10) });

    expect(status).toBe(422);
    expect(body.type).toBe("urn:soldi:error:insufficient-cofrinho");
    expect((await user.get("/api/settings")).body.opening_date).toBe(lastMonth);
    const earlier = await user.patch("/api/settings", { opening_date: monthsBefore(lastMonth, 1) });
    expect(earlier.status, JSON.stringify(earlier.body)).toBe(200);
  });
});
