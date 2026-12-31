import { sql } from "drizzle-orm";
import { Client } from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { Session } from "../../../../../test/harness.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import {
  addDays,
  CEILING,
  firstField,
  monthsFrom,
  place,
  type Row,
  slug,
  TRANSACTIONS,
  uri,
  useTransactions,
} from "./helpers.ts";

const {
  db,
  send,
  anotherUser,
  categoryId,
  openAt,
  opened,
  created,
  spend,
  repeat,
  month,
  only,
  run,
  count,
  wipe,
  insertCard,
  archiveCard,
  insertBill,
  insertPayment,
  withdraw,
  balanceOf,
  createReserva,
  deposit,
  fillTo,
  releaseWhenWaiting,
  holdSeries,
  holding,
  behind,
  commit,
} = useTransactions();

describe("transactions routes", () => {
  it("create_answers_the_entry_with_its_category_and_list_orders_the_month", async () => {
    const user = await opened("ana@example.com");
    const salary = await categoryId(user, "Salário");

    const { status, body: created } = await user.post(TRANSACTIONS, {
      date: "2026-11-03",
      amount: "5000.5",
      kind: "income",
      category_id: salary,
      note: "  novembro ",
    });

    expect(status, JSON.stringify(created)).toBe(201);
    expect(created.amount).toBe("5000.50");
    expect(created.kind).toBe("income");
    expect(created.note).toBe("novembro");
    expect(created.date).toBe("2026-11-03");
    expect(created.category).toMatchObject({
      id: salary,
      name: "Salário",
      icon: "briefcase",
      color: "cat-11",
      kind: "income",
    });
    const market = await spend(user, "2026-11-05", "12", "Mercado");
    expect(market.note).toBeNull();
    await spend(user, "2026-10-31", "7", "Mercado");
    await spend(user, "2026-12-01", "8", "Mercado");

    const { status: listed } = await user.get(`${TRANSACTIONS}?month=2026-11`);

    expect(listed).toBe(200);
    const november = await month(user, "2026-11");
    expect(november.map((entry) => entry.date)).toEqual(["2026-11-05", "2026-11-03"]);
    expect(november[0]).toEqual(market);
    expect(november[1]).toEqual(created);
    expect(await month(user, "2026-10")).toHaveLength(1);
  });

  it("entries_of_one_day_come_newest_first", async () => {
    const user = await opened("ana@example.com");
    const ids: unknown[] = [];
    for (const amount of ["1", "2", "3", "4", "5"]) {
      ids.push((await spend(user, "2026-11-05", amount, "Mercado")).id);
    }

    const listed = await month(user, "2026-11");

    expect(listed.map((entry) => entry.id)).toEqual(ids.reverse());
  });

  it("an_entry_before_the_opening_date_is_refused", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-05");
    const market = await categoryId(user, "Mercado");

    const { status, body: problem } = await user.post(TRANSACTIONS, {
      date: "2026-11-04",
      amount: "10",
      kind: "daily",
      category_id: market,
    });

    expect(status).toBe(422);
    expect(slug(problem)).toBe("before-opening-date");
    const created = await spend(user, "2026-11-05", "10", "Mercado");
    const patched = await user.patch(uri(created), { date: "2026-10-31" });
    expect(patched.status).toBe(422);
    expect(slug(patched.body)).toBe("before-opening-date");
    expect((await month(user, "2026-11"))[0]?.date).toBe("2026-11-05");
  });

  it("create_refuses_bad_amounts_notes_and_kinds", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");
    const body = (amount: unknown, kind: string, note: unknown) => ({
      date: "2026-11-05",
      amount,
      kind,
      category_id: market,
      note,
    });

    for (const [request, field] of [
      [body("10.005", "daily", null), "amount"],
      [body("0", "daily", null), "amount"],
      [body("-5", "daily", null), "amount"],
      [body("10000000000", "daily", null), "amount"],
      [body(10, "daily", null), "amount"],
      [body("10", "daily", "x".repeat(501)), "note"],
      [body("10", "daily", "a\0b"), "note"],
      [body("10", "income", null), "category_id"],
      [body("10", "bill", null), "category_id"],
    ] as const) {
      const { status, body: problem } = await user.post(TRANSACTIONS, request);
      expect(status, JSON.stringify(request)).toBe(422);
      expect(firstField(problem), JSON.stringify(request)).toBe(field);
    }
    const { status } = await user.post(TRANSACTIONS, body("10.500", "daily", "x".repeat(500)));
    expect(status).toBe(201);
    expect(await month(user, "2026-11")).toHaveLength(1);
  });

  it("an_archived_unknown_or_foreign_category_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const pets = await categoryId(ana, "Pets");
    expect((await ana.delete(`/api/categories/${pets}`)).status).toBe(204);
    const theirs = await categoryId(bia, "Mercado");

    for (const category of [pets, theirs, "00000000-0000-0000-0000-000000000000"]) {
      const { status } = await ana.post(TRANSACTIONS, {
        date: "2026-11-05",
        amount: "10",
        kind: "daily",
        category_id: category,
      });
      expect(status).toBe(404);
    }
  });

  it("patch_changes_only_the_given_fields_and_keeps_kind_and_category_together", async () => {
    const user = await opened("ana@example.com");
    const created = await spend(user, "2026-11-05", "12", "Mercado");
    const path = uri(created);

    const { status, body: noted } = await user.patch(path, { amount: "15.25", note: "feira" });
    expect(status, JSON.stringify(noted)).toBe(200);
    expect(noted.amount).toBe("15.25");
    expect(noted.note).toBe("feira");
    expect(noted.date).toBe("2026-11-05");
    expect((noted.category as Row).name).toBe("Mercado");

    expect((await user.patch(path, {})).body).toEqual(noted);
    expect((await user.patch(path, { amount: null, date: null })).body).toEqual(noted);
    expect((await user.patch(path, { note: null })).body.note).toBeNull();

    const kind = await user.patch(path, { kind: "bill" });
    expect(kind.status).toBe(422);
    expect(firstField(kind.body)).toBe("category_id");
    const amount = await user.patch(path, { amount: "1.001" });
    expect(amount.status).toBe(422);
    expect(firstField(amount.body)).toBe("amount");

    const rent = await categoryId(user, "Aluguel");
    const { status: movedStatus, body: moved } = await user.patch(path, {
      kind: "bill",
      category_id: rent,
      date: "2026-11-01",
    });
    expect(movedStatus, JSON.stringify(moved)).toBe(200);
    expect(moved.kind).toBe("bill");
    expect((moved.category as Row).name).toBe("Aluguel");
    expect(moved.date).toBe("2026-11-01");
    expect((await month(user, "2026-11"))[0]).toEqual(moved);
  });

  it("an_entry_keeps_its_archived_category_until_moved", async () => {
    const user = await opened("ana@example.com");
    const created = await spend(user, "2026-11-05", "12", "Pets");
    const pets = String((created.category as Row).id);
    await user.delete(`/api/categories/${pets}`);

    const { status, body: edited } = await user.patch(uri(created), { amount: "13" });
    expect(status, JSON.stringify(edited)).toBe(200);
    expect((edited.category as Row).name).toBe("Pets");
    expect((await user.patch(uri(created), { category_id: pets })).status).toBe(404);
  });

  it("delete_removes_the_entry", async () => {
    const user = await opened("ana@example.com");
    const created = await spend(user, "2026-11-05", "12", "Mercado");

    expect((await user.delete(uri(created))).status).toBe(204);

    expect((await user.delete(uri(created))).status).toBe(404);
    expect((await user.patch(uri(created), { amount: "1" })).status).toBe(404);
    expect(await month(user, "2026-11")).toEqual([]);
  });

  it("another_users_entry_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const created = await spend(ana, "2026-11-05", "12", "Mercado");

    expect((await bia.patch(uri(created), { amount: "1" })).status).toBe(404);
    expect((await bia.delete(uri(created))).status).toBe(404);
    expect(await month(bia, "2026-11")).toEqual([]);
    expect((await month(ana, "2026-11"))[0]?.amount).toBe("12.00");
  });

  it("a_bad_month_is_422_a_missing_one_400_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");

    for (const value of ["2026-13", "2026-1", "26-11", "2026/11", "2026-11-01", "abcd-ef"]) {
      const { status, body: problem } = await user.get(`${TRANSACTIONS}?month=${value}`);
      expect(status, value).toBe(422);
      expect(firstField(problem)).toBe("month");
    }
    const { status, body: problem } = await user.get(TRANSACTIONS);
    expect(status).toBe(400);
    expect(problem.type).toBe("urn:soldi:error:bad-request");
    expect((await user.delete(`${TRANSACTIONS}/not-a-uuid`)).status).toBe(400);
    expect((await send({ method: "GET", url: `${TRANSACTIONS}?month=2026-11` })).statusCode).toBe(401);
  });

  it("the_list_filters_by_category_and_a_foreign_category_lists_nothing", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const market = await spend(ana, "2026-11-05", "12", "Mercado");
    await spend(ana, "2026-11-06", "30", "Comer fora");
    await spend(ana, "2026-10-06", "9", "Mercado");
    await spend(bia, "2026-11-05", "40", "Mercado");
    const category = String((market.category as Row).id);

    const { status, body: listed } = await ana.get(`${TRANSACTIONS}?month=2026-11&category_id=${category}`);

    expect(status, JSON.stringify(listed)).toBe(200);
    expect(listed).toEqual([market]);
    const theirs = await bia.get(`${TRANSACTIONS}?month=2026-11&category_id=${category}`);
    expect([theirs.status, theirs.body]).toEqual([200, []]);
    expect((await ana.get(`${TRANSACTIONS}?month=2026-11&category_id=nope`)).status).toBe(400);
  });

  it("sol30_a_month_counts_and_deletes_only_its_days_bill_payments_included", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    await spend(ana, "2026-10-31", "1", "Mercado");
    await spend(ana, "2026-11-01", "2", "Mercado");
    await spend(ana, "2026-11-30", "3", "Mercado");
    await spend(ana, "2026-12-01", "4", "Mercado");
    const bill = await insertBill(await categoryId(ana, "Aluguel"), "Aluguel");
    await insertPayment(bill, "2026-11-05", "100");
    await spend(bia, "2026-11-10", "9", "Mercado");

    expect(await count(ana, "2026-11")).toBe(3);
    expect(await wipe(ana, "2026-11")).toBe(3);

    expect(await count(ana, "2026-11")).toBe(0);
    expect(await month(ana, "2026-10")).toHaveLength(1);
    expect(await month(ana, "2026-12")).toHaveLength(1);
    expect(await count(bia, "2026-11")).toBe(1);
    const { rows } = await db().execute<{ live: number }>(
      sql`SELECT count(*)::int AS live FROM recurring_bills WHERE id = ${bill}::uuid AND archived_at IS NULL`,
    );
    expect(rows[0]?.live).toBe(1);
    expect(await wipe(ana, "2026-11")).toBe(0);
  });

  it.each([
    { today: "2026-11-09", when: "before", skips: [] },
    { today: "2026-11-10", when: "on", skips: [{ month: "2026-11-01", skipped: true }] },
  ])("sol295_deleting_a_fatura_payment_skips_it_only_once_due_$when", async ({ today, skips }) => {
    vi.stubEnv("SOLDI_TEST_CLOCK", "1");
    vi.stubEnv("SOLDI_TODAY", today);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const ana = await opened("ana@example.com");
    const card = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const purchase = { date: "2026-11-02", amount: "100", kind: "daily", card_id: card };
    const payment = await insertPayment(card, "2026-11-10", "100");
    await created(ana, { ...purchase, category_id: await categoryId(ana, "Mercado") });

    expect((await ana.delete(uri({ id: payment }))).status).toBe(204);

    const { rows } = await db().execute(
      sql`SELECT month::text AS month, skipped FROM bill_months WHERE bill_id = ${card}::uuid`,
    );
    expect(rows).toEqual(skips);
  });

  it("sol30_a_year_spans_january_to_december_and_all_takes_every_date", async () => {
    const ana = await opened("ana@example.com", "2025-12-31");
    const bia = await opened("bia@example.com");
    for (const date of ["2025-12-31", "2026-01-01", "2026-12-31", "2027-01-01"]) {
      await spend(ana, date, "1", "Mercado");
    }
    await spend(bia, "2026-11-10", "9", "Mercado");

    expect(await count(ana, "2026")).toBe(2);
    expect(await count(ana, "2025")).toBe(1);
    expect(await count(ana, "all")).toBe(4);
    expect(await wipe(ana, "2026")).toBe(2);
    expect(await count(ana, "all")).toBe(2);
    expect(await wipe(ana, "all")).toBe(2);

    expect(await count(ana, "all")).toBe(0);
    expect(await wipe(ana, "all")).toBe(0);
    expect(await count(bia, "all")).toBe(1);
  });

  it("sol30_a_bad_or_missing_period_is_400", async () => {
    const user = await opened("ana@example.com");
    await spend(user, "2026-11-05", "1", "Mercado");

    for (const query of [
      "?period=2026-13",
      "?period=99",
      "?period=",
      "?period=1999",
      "?period=2101",
      "?period=1999-01",
      "?period=2101-01",
      "?period=ALL",
      "?period=2026-1",
      "",
    ]) {
      const { status, body: problem } = await user.get(`${TRANSACTIONS}/count${query}`);
      expect(status, `count ${query}`).toBe(400);
      expect(problem.type).toBe("urn:soldi:error:bad-request");
      expect((await user.delete(`${TRANSACTIONS}${query}`)).status, `delete ${query}`).toBe(400);
    }
    expect(await count(user, "2100")).toBe(0);
    expect(await count(user, "2100-12")).toBe(0);
    expect(await wipe(user, "2100-12")).toBe(0);
    expect(await count(user, "all")).toBe(1);
  });

  it("sol30_cofrinho_deposits_and_resgates_go_but_the_cofrinho_and_categories_stay", async () => {
    const user = await opened("ana@example.com");
    const reserva = await createReserva(user);
    await deposit(user, reserva, "2026-10-15", "100");
    await deposit(user, reserva, "2026-11-03", "500");
    await withdraw(user, reserva, "2026-11-04", "200");
    const categories = await user.list("/api/categories");

    expect(await count(user, "2026-11")).toBe(2);
    expect(await wipe(user, "2026-11")).toBe(2);

    expect(await balanceOf(reserva)).toBe("100.00");
    expect(await user.list("/api/categories")).toEqual(categories);
  });

  it("sol30_a_leap_day_counts_under_its_month_and_year", async () => {
    const user = await opened("ana@example.com");
    await spend(user, "2028-02-29", "1", "Mercado");
    await spend(user, "2028-03-01", "2", "Mercado");

    expect(await count(user, "2028-02")).toBe(1);
    expect(await count(user, "2028")).toBe(2);
    expect(await wipe(user, "2028-02")).toBe(1);
    expect(await count(user, "2028")).toBe(1);
  });

  it("d28_only_a_daily_entry_goes_on_one_of_your_cards", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const porto = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const theirs = await insertCard(await categoryId(bia, "Cartão"), "Nubank");
    const light = await categoryId(ana, "Luz");
    const conta = await insertBill(light, "Luz");
    const market = await categoryId(ana, "Mercado");
    const onCard = (kind: string, category: string, card: string) => ({
      date: "2026-11-05",
      amount: "30",
      kind,
      category_id: category,
      card_id: card,
    });

    for (const body of [
      onCard("bill", light, porto),
      onCard("daily", market, conta),
      onCard("daily", market, theirs),
    ]) {
      const { status, body: problem } = await ana.post(TRANSACTIONS, body);
      expect(status, JSON.stringify(body)).toBe(422);
      expect(firstField(problem), JSON.stringify(body)).toBe("card_id");
    }
    const { status, body: spent } = await ana.post(TRANSACTIONS, onCard("daily", market, porto));
    expect(status, JSON.stringify(spent)).toBe(201);
    expect(spent.card_id).toBe(porto);
    const parcelas = await ana.post(TRANSACTIONS, {
      ...onCard("daily", market, porto),
      date: "2026-11-06",
      installments: 3,
    });
    expect(parcelas.status, JSON.stringify(parcelas.body)).toBe(201);
    for (const value of ["2026-11", "2026-12", "2027-01"]) {
      const parcela = (await month(ana, value)).find((entry) => entry.series !== null);
      expect(parcela?.card_id, value).toBe(porto);
    }
  });

  it("d28_card_entries_follow_their_series_and_outlive_an_archived_card", async () => {
    const ana = await opened("ana@example.com");
    const porto = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const gasto = await categoryId(ana, "Gasto");
    const onCard = (date: string) => ({ date, amount: "30", kind: "daily", category_id: gasto, card_id: porto });
    const { body: plain } = await ana.post(TRANSACTIONS, { ...onCard("2026-11-05"), installments: 3 });

    const { status: clearedStatus, body: cleared } = await ana.patch(`${uri(plain)}?scope=following`, {
      card_id: null,
    });
    expect(clearedStatus, JSON.stringify(cleared)).toBe(200);
    expect(cleared.card_id).toBeNull();
    expect((await month(ana, "2027-01"))[0]?.card_id).toBeNull();

    const { body: spent } = await ana.post(TRANSACTIONS, onCard("2026-11-06"));
    await archiveCard(porto);

    for (const patch of [{ amount: "12" }, { card_id: porto }]) {
      const { status, body: kept } = await ana.patch(uri(spent), patch);
      expect(status, JSON.stringify(kept)).toBe(200);
      expect(kept.card_id).toBe(porto);
    }
    const light = await categoryId(ana, "Luz");
    for (const [entry, patch] of [
      [plain, { card_id: porto }],
      [spent, { kind: "bill", category_id: light }],
    ] as const) {
      const { status, body: problem } = await ana.patch(uri(entry), patch);
      expect(status, JSON.stringify(patch)).toBe(422);
      expect(firstField(problem), JSON.stringify(patch)).toBe("card_id");
    }
  });

  it("a_conta_fixa_payment_stays_a_saida_and_a_month_holds_one", async () => {
    const ana = await opened("ana@example.com");
    const rent = await categoryId(ana, "Aluguel");
    const bill = await insertBill(rent, "Aluguel");
    const payment = await insertPayment(bill, "2026-11-05", "100");
    const other = await insertPayment(bill, "2026-12-05", "100");
    const path = `${TRANSACTIONS}/${payment}`;

    const kind = await ana.patch(path, { kind: "daily", category_id: await categoryId(ana, "Mercado") });
    expect(kind.status).toBe(422);
    expect(firstField(kind.body)).toBe("kind");
    const twice = await ana.patch(`${TRANSACTIONS}/${other}`, { date: "2026-11-20", bill_month: "2026-11" });
    expect(twice.status, JSON.stringify(twice.body)).toBe(409);
    expect(slug(twice.body)).toBe("bill-already-paid");
    const { status, body: moved } = await ana.patch(path, { amount: "120", date: "2026-11-06" });
    expect(status, JSON.stringify(moved)).toBe(200);
    expect([moved.amount, moved.recurring_bill_id]).toEqual(["120.00", bill]);
  });

  it("repeat_months_outside_2_to_60_is_refused", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    for (const months of [1, 61, 0]) {
      const { status, body: problem } = await user.post(TRANSACTIONS, {
        date: "2026-11-05",
        amount: "10",
        kind: "daily",
        category_id: market,
        repeat_months: months,
      });
      expect(status, String(months)).toBe(422);
      expect((problem.errors as Row[])[0]).toEqual({ field: "repeat_months", message: "must be 2 to 60" });
    }
    expect(await month(user, "2026-11")).toEqual([]);
    expect(place(await repeat(user, "2026-11-05", "10", 60))).toEqual([1, 60]);
  });

  it("installments_out_of_range_with_repeat_or_too_small_are_refused", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    for (const [amount, extra, message] of [
      ["10", { installments: 1 }, "must be 2 to 60"],
      ["10", { installments: 61 }, "must be 2 to 60"],
      ["10", { installments: 3, repeat_months: 3 }, "cannot be combined with repeat_months"],
      ["0.05", { installments: 6 }, "must leave every installment above zero"],
    ] as const) {
      const request = { date: "2026-11-05", amount, kind: "daily", category_id: market, ...extra };
      const { status, body: problem } = await user.post(TRANSACTIONS, request);
      expect(status, JSON.stringify(problem)).toBe(422);
      expect((problem.errors as Row[])[0]).toEqual({ field: "installments", message });
    }
    expect(await month(user, "2026-11")).toEqual([]);
  });

  it("sol118_first_installment_needs_installments_and_stays_inside_them", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    for (const [installments, first] of [
      [null, 2],
      [10, 0],
      [10, 11],
    ]) {
      const { status, body: problem } = await user.post(TRANSACTIONS, {
        date: "2026-11-05",
        amount: "100",
        kind: "daily",
        category_id: market,
        installments,
        first_installment: first,
      });
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem)).toBe("first_installment");
    }
    expect(await month(user, "2026-11")).toEqual([]);
  });

  it("a_date_after_2100_is_refused", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    const { status, body: problem } = await user.post(TRANSACTIONS, {
      date: "2101-01-31",
      amount: "100",
      kind: "daily",
      category_id: market,
      installments: 10,
    });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstField(problem)).toBe("date");
  });

  it("d36_open_ended_is_for_entradas_and_diario_alone", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");
    const rent = await categoryId(user, "Aluguel");
    const today = todaySaoPaulo();
    const fixo: Row = { date: today, amount: "30", kind: "daily", category_id: market, open_ended: true };

    for (const [extra, field] of [
      [{ kind: "bill", category_id: rent }, "open_ended"],
      [{ repeat_months: 6 }, "open_ended"],
      [{ installments: 6 }, "open_ended"],
      [{ installments: 6, first_installment: 2 }, "open_ended"],
      [{ first_installment: 2 }, "first_installment"],
    ] as const) {
      const { status, body: problem } = await user.post(TRANSACTIONS, { ...fixo, ...extra });
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem), JSON.stringify(problem)).toBe(field);
    }
    expect(await month(user, today.slice(0, 7))).toEqual([]);

    const { status, body: weekly } = await user.post(TRANSACTIONS, { ...fixo, repeat_every: "week" });

    expect(status, JSON.stringify(weekly)).toBe(201);
    expect((weekly.series as Row).every).toBe("week");
    const entries: Row[] = [];
    for (const value of monthsFrom(today.slice(0, 7), 12)) entries.push(...(await month(user, value)));
    const dates = entries.map((entry) => String(entry.date)).sort();
    expect(dates[0]).toBe(today);
    expect(dates.every((date, index) => index === 0 || addDays(dates[index - 1] ?? "", 7) === date)).toBe(true);
    const last = dates.at(-1) ?? "";
    const horizon = addDays(`${monthsFrom(today.slice(0, 7), 13).at(-1)}-01`, -1);
    expect(last <= horizon && horizon < addDays(last, 7)).toBe(true);
    const lastEntry = entries.find((entry) => entry.date === last) as Row;
    expect(place(lastEntry)).toEqual([dates.length, dates.length]);
  });

  it("sol67_a_period_cutting_a_series_in_half_leaves_the_rest_ranked", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);

    expect(await wipe(user, "2026")).toBe(2);

    for (const value of monthsFrom("2026-11", 2)) expect(await month(user, value), value).toEqual([]);
    const rest = await run(user, "2027-01", 10);
    expect(rest.map(place)).toEqual(rest.map((_entry, index) => [index + 1, 10]));
  });

  it("d32_a_member_keeps_its_series_step", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-12", "150", 3, "week");

    const { status, body: problem } = await user.patch(uri(first), { repeat_every: "month", note: "x" });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect((problem.errors as Row[])[0]).toEqual({ field: "repeat_every", message: "a series keeps its step" });
    const entries = await month(user, "2026-11");
    expect(entries).toHaveLength(3);
    expect(entries.every((entry) => entry.note === null)).toBe(true);
    const { status: sameStatus, body: same } = await user.patch(uri(first), { repeat_every: "week", note: "diarista" });
    expect(sameStatus, JSON.stringify(same)).toBe(200);
    expect((same.series as Row).every).toBe("week");

    const standalone = await spend(user, "2026-11-05", "40", "Mercado");
    const refused = await user.patch(uri(standalone), { repeat_every: "year" });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(firstField(refused.body)).toBe("repeat_every");
    const { status: yearlyStatus, body: yearly } = await user.patch(uri(standalone), {
      repeat_months: 3,
      repeat_every: "year",
    });
    expect(yearlyStatus, JSON.stringify(yearly)).toBe(200);
    expect([(yearly.series as Row).every, (yearly.series as Row).last_date]).toEqual(["year", "2028-11-05"]);
    expect(((await only(user, "2027-11")).series as Row).every).toBe("year");
    expect(await month(user, "2026-12")).toEqual([]);
  });
});

describe("cofrinho entries", () => {
  it("the_movements_of_a_deleted_cofrinho_are_read_only", async () => {
    const today = todaySaoPaulo();
    const user = await opened("ana@example.com", `${today.slice(0, 7)}-01`);
    const reserva = await createReserva(user, { target: "10000", deadline: "2027-06-30" });
    const saved = await deposit(user, reserva, today, "3000");
    const resgate = await withdraw(user, reserva, today, "3000");
    await db().execute(sql`UPDATE categories SET archived_at = now() WHERE id = ${reserva}::uuid`);

    for (const id of [resgate, String(saved.id)]) {
      const path = `${TRANSACTIONS}/${id}`;
      for (const { status, body: problem } of [
        await user.delete(path),
        await user.patch(path, { amount: "1" }),
        await user.patch(path, { note: "x" }),
      ]) {
        expect(status, JSON.stringify(problem)).toBe(422);
        expect(slug(problem)).toBe("archived-cofrinho");
      }
    }
    const movements = await month(user, today.slice(0, 7));
    expect(movements.map((entry) => entry.amount)).toEqual(["3000.00", "3000.00"]);
  });

  it("d58_a_resgate_is_dated_today_or_earlier", async () => {
    const today = todaySaoPaulo();
    const user = await opened("ana@example.com", `${today.slice(0, 7)}-01`);
    const reserva = await createReserva(user);
    await deposit(user, reserva, today, "100");
    const future = await user.post(`/api/cofrinhos/${reserva}/withdraw`, { date: addDays(today, 1), amount: "10" });
    expect(future.status, JSON.stringify(future.body)).toBe(422);
    expect(slug(future.body)).toBe("future-resgate");
    const resgate = await withdraw(user, reserva, today, "10");

    const { status, body: problem } = await user.patch(`${TRANSACTIONS}/${resgate}`, { date: addDays(today, 1) });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(slug(problem)).toBe("future-resgate");
    expect(await count(user, "all")).toBe(2);
    expect(await balanceOf(reserva)).toBe("90.00");
  });

  it("sol194_a_resgate_keeps_its_kind_and_category", async () => {
    const today = todaySaoPaulo();
    const user = await opened("ana@example.com", `${today.slice(0, 7)}-01`);
    const reserva = await createReserva(user);
    await deposit(user, reserva, today, "500");
    const resgate = `${TRANSACTIONS}/${await withdraw(user, reserva, today, "200")}`;
    const aluguel = await categoryId(user, "Aluguel");
    const salario = await categoryId(user, "Salário");

    const refused = [
      [await user.patch(resgate, { kind: "bill", category_id: aluguel }), "kind"],
      [await user.patch(resgate, { category_id: salario }), "category_id"],
    ] as const;

    for (const [{ status, body: problem }, field] of refused) {
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem)).toBe(field);
    }
    const kept = await user.patch(resgate, { kind: "income", category_id: await categoryId(user, "Resgate") });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(await balanceOf(reserva)).toBe("300.00");
  });

  it("sol194_resgate_takes_only_a_cofrinho_resgate", async () => {
    const today = todaySaoPaulo();
    const user = await opened("ana@example.com", `${today.slice(0, 7)}-01`);
    const resgate = await categoryId(user, "Resgate");
    const typed = await user.post(TRANSACTIONS, { date: today, amount: "100", kind: "income", category_id: resgate });
    const { body: entry } = await user.post(TRANSACTIONS, {
      date: today,
      amount: "100",
      kind: "income",
      category_id: await categoryId(user, "Salário"),
    });

    for (const { status, body: problem } of [typed, await user.patch(uri(entry), { category_id: resgate })]) {
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem)).toBe("category_id");
    }
    expect(await count(user, "all")).toBe(1);
  });

  it("d58_a_write_that_leaves_a_cofrinho_negative_on_any_day_changes_nothing", async () => {
    const today = todaySaoPaulo();
    const firstOfMonth = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    firstOfMonth.setUTCMonth(firstOfMonth.getUTCMonth() - 1);
    const lastMonth = firstOfMonth.toISOString().slice(0, 10);
    const user = await opened("ana@example.com", lastMonth);
    const reserva = await createReserva(user);
    const saved = uri(await deposit(user, reserva, lastMonth, "500"));
    const resgate = `${TRANSACTIONS}/${await withdraw(user, reserva, today, "500")}`;
    const aluguel = await categoryId(user, "Aluguel");

    const refused = [
      await user.delete(saved),
      await user.patch(saved, { amount: "100" }),
      await user.patch(saved, { category_id: aluguel }),
      await user.patch(resgate, { amount: "600" }),
      await user.delete(`${TRANSACTIONS}?period=${lastMonth.slice(0, 7)}`),
    ];

    for (const { status, body: problem } of refused) {
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(slug(problem)).toBe("insufficient-cofrinho");
    }
    expect(slug((await user.patch(saved, { date: addDays(today, 1) })).body)).toBe("future-guardar");
    expect(await count(user, "all")).toBe(2);
    expect(await balanceOf(reserva)).toBe("0.00");
    expect((await user.delete(resgate)).status).toBe(204);
    expect((await user.delete(saved)).status).toBe(204);
  });

  const gymSeries = async (user: Session, first: string): Promise<Row> => {
    const { body: gym } = await user.post("/api/categories", { name: "Academia", kind: "bill" });
    return repeatBill(user, first, String(gym.id), "90", 3);
  };

  const repeatBill = async (user: Session, date: string, category: string, amount: string, total: number) => {
    const { status, body } = await user.post(TRANSACTIONS, {
      date,
      amount,
      kind: "bill",
      category_id: category,
      repeat_months: total,
    });
    expect(status, JSON.stringify(body)).toBe(201);
    return body;
  };

  const seriesMember = async (user: Session, value: string, series: Row): Promise<string> => {
    const found = (await month(user, value)).find(
      (entry) => (entry.series as Row | null)?.id === (series.series as Row).id,
    );
    return `${TRANSACTIONS}/${String(found?.id)}`;
  };

  const expectArchived = ({ status, body }: { status: number; body: Row }) => {
    expect(status, JSON.stringify(body)).toBe(422);
    expect(slug(body)).toBe("archived-cofrinho");
  };

  it("following_on_a_series_with_a_deleted_cofrinho_member_writes_nothing", async () => {
    const today = todaySaoPaulo();
    const first = `${today.slice(0, 7)}-01`;
    const user = await opened("ana@example.com", first);
    const viagem = await createReserva(user, { target: "100" }, "Viagem");
    const series = await gymSeries(user, first);
    const third = await seriesMember(user, monthsFrom(first, 3)[2] ?? "", series);
    const moved = await user.patch(third, { category_id: viagem });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await db().execute(sql`UPDATE categories SET archived_at = now() WHERE id = ${viagem}::uuid`);
    const head = uri(series);

    expectArchived(await user.patch(`${head}?scope=following`, { note: "x" }));
    expectArchived(await user.delete(`${head}?scope=following`));
    expect(await count(user, "all")).toBe(3);

    const noted = await user.patch(head, { note: "x" });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
    expect((await user.delete(head)).status).toBe(204);
  });

  it("d33_all_refuses_when_an_earlier_deposit_sits_in_a_deleted_cofrinho", async () => {
    const today = todaySaoPaulo();
    const first = `${today.slice(0, 7)}-01`;
    const user = await opened("ana@example.com", first);
    const viagem = await createReserva(user, { target: "100" }, "Viagem");
    const series = await gymSeries(user, first);
    const moved = await user.patch(uri(series), { category_id: viagem });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await withdraw(user, viagem, today, "90");
    await db().execute(sql`UPDATE categories SET archived_at = now() WHERE id = ${viagem}::uuid`);
    const second = await seriesMember(user, monthsFrom(first, 2)[1] ?? "", series);

    expectArchived(await user.patch(`${second}?scope=all`, { note: "x" }));
    expectArchived(await user.delete(`${second}?scope=all`));
    expect(await count(user, "all")).toBe(4);

    const noted = await user.patch(`${second}?scope=following`, { note: "x" });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
  });

  it("d58_deleting_the_rest_of_a_spent_deposit_series_changes_nothing", async () => {
    const today = todaySaoPaulo();
    const lastMonth = `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`;
    const user = await opened("ana@example.com", lastMonth);
    const reserva = await createReserva(user, { target: "10000", deadline: "2027-06-30" });
    const head = await repeatBill(user, lastMonth, reserva, "500", 12);
    await withdraw(user, reserva, today, "1000");

    const { status, body: problem } = await user.delete(`${uri(head)}?scope=following`);

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(slug(problem)).toBe("insufficient-cofrinho");
    expect(await count(user, "all")).toBe(13);
  });
});

describe("entry ceiling", () => {
  const spendToday = async (user: Session, extra: Row = {}): Promise<{ status: number; body: Row }> =>
    user.post(TRANSACTIONS, {
      date: todaySaoPaulo(),
      amount: "10",
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      ...extra,
    });

  const expectQuota = ({ status, body }: { status: number; body: Row }) => {
    expect(status, JSON.stringify(body)).toBe(422);
    expect(body.type).toBe("urn:soldi:error:quota");
  };

  const threeYearsOn = (): string => monthsFrom(todaySaoPaulo().slice(0, 7), 37).at(-1) ?? "";

  it("an_open_series_stops_growing_at_the_ceiling_and_reads_still_answer", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const { status, body: fixo } = await spendToday(ana, { open_ended: true, repeat_every: "week" });
    expect(status, JSON.stringify(fixo)).toBe(201);
    await fillTo(ana, fixo, CEILING - 2);

    const read = await ana.get(`${TRANSACTIONS}?month=${threeYearsOn()}`);

    expect(read.status).toBe(200);
    expect(await count(ana, "all")).toBe(CEILING);
  });

  it("a_bill_payment_a_resgate_and_a_series_growth_stop_at_the_ceiling", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const reserva = await createReserva(ana, {});
    const bill = await ana.post("/api/bills", {
      name: "Aluguel",
      amount: "100",
      due_day: 5,
      category_id: await categoryId(ana, "Escola"),
    });
    expect(bill.status, JSON.stringify(bill.body)).toBe(201);
    const { status, body: series } = await spendToday(ana, { repeat_months: 2 });
    expect(status, JSON.stringify(series)).toBe(201);
    const { status: depositStatus, body: deposited } = await spendToday(ana, { kind: "bill", category_id: reserva });
    expect(depositStatus, JSON.stringify(deposited)).toBe(201);
    await fillTo(ana, deposited, CEILING);

    expectQuota(await ana.post(`/api/bills/${String(bill.body.id)}/pay`, { date: todaySaoPaulo() }));
    expectQuota(await ana.post(`/api/cofrinhos/${reserva}/withdraw`, { date: todaySaoPaulo(), amount: "10" }));
    expectQuota(await ana.patch(uri(series), { repeat_months: 4 }));
    expect(await count(ana, "all")).toBe(CEILING);
  });

  it("a_read_at_the_ceiling_takes_no_series_lock", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const { status, body: fixo } = await spendToday(ana, { open_ended: true, repeat_every: "week" });
    expect(status, JSON.stringify(fixo)).toBe(201);
    await fillTo(ana, fixo, CEILING);
    const lock = await holdSeries(fixo);

    try {
      const read = await ana.get(`${TRANSACTIONS}?month=${threeYearsOn()}`);
      expect(read.status).toBe(200);
    } finally {
      await commit(lock);
    }
    expect(await count(ana, "all")).toBe(CEILING);
  });

  it("new_entries_stop_at_the_account_ceiling_and_other_accounts_go_on", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const bia = await opened("bia@example.com", "2026-01-01");
    const { body: first } = await spendToday(ana);
    await fillTo(ana, first, CEILING - 1);

    expectQuota(await spendToday(ana, { repeat_months: 2 }));
    expect((await spendToday(ana)).status).toBe(201);
    expectQuota(await spendToday(ana));
    expectQuota(await ana.patch(uri(first), { repeat_months: 3 }));

    expect(await count(ana, "all")).toBe(CEILING);
    expect((await spendToday(bia)).status).toBe(201);
  });

  it("concurrent_creates_at_the_ceiling_never_pass_it", async () => {
    const ana = await opened("ana@example.com", "2026-01-01");
    const { body: first } = await spendToday(ana);
    await fillTo(ana, first, CEILING - 1);
    const { body: me } = await ana.get("/api/auth/me");
    const lock = await db().$client.connect();
    await lock.query("BEGIN");
    await lock.query("SELECT pg_advisory_xact_lock(hashtextextended('entries:' || $1, 0))", [String(me.id)]);

    const [statuses] = await Promise.all([
      Promise.all([spendToday(ana), spendToday(ana), spendToday(ana)]),
      releaseWhenWaiting(lock, 3),
    ]);

    expect(statuses.filter(({ status }) => status === 201)).toHaveLength(1);
    expect(await count(ana, "all")).toBe(CEILING);
  });
});

describe("a fatura paid in full stays in full", () => {
  const onDay = (day: string) => {
    vi.stubEnv("SOLDI_TEST_CLOCK", "1");
    vi.stubEnv("SOLDI_TODAY", day);
  };

  const openedOn = async (opening: string, email = "ana@example.com"): Promise<Session> => {
    onDay(opening);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const user = await anotherUser(email);
    await openAt(user, "1000", opening);
    return user;
  };

  const c6 = async (user: Session, name = "C6"): Promise<string> => {
    const { status, body } = await user.post("/api/bills", { name, due_day: 15, closing_day: 5 });
    expect(status, JSON.stringify(body)).toBe(201);
    return String(body.id);
  };

  const buy = async (user: Session, card: string, date: string, amount: string, extra: Row = {}): Promise<Row> =>
    created(user, {
      date,
      amount,
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      card_id: card,
      ...extra,
    });

  const edit = async (user: Session, entry: Row, patch: Row, scope = "this") => {
    const { status, body } = await user.patch(`${uri(entry)}?scope=${scope}`, patch);
    expect(status, JSON.stringify(body)).toBe(200);
  };

  const remove = async (user: Session, entry: Row) => {
    expect((await user.delete(uri(entry))).status).toBe(204);
  };

  const pay = async (user: Session, card: string, value: string, date: string, amount: string): Promise<Row> => {
    const { status, body } = await user.post(`/api/bills/${card}/pay?month=${value}`, { date, amount });
    expect(status, JSON.stringify(body)).toBe(201);
    return body;
  };

  const settleOn = async (user: Session, day: string) => {
    onDay(day);
    expect((await user.get("/api/bills")).status).toBe(200);
  };

  const paymentsOf = async (card: string): Promise<[string, string][]> => {
    const { rows } = await db().execute<{ date: string; amount: string }>(sql`
      SELECT date::text AS date, amount::text AS amount FROM transactions
      WHERE recurring_bill_id = ${card}::uuid ORDER BY date`);
    return rows.map((row) => [row.date, row.amount]);
  };

  const skipsOf = async (card: string): Promise<unknown[]> => {
    const { rows } = await db().execute(
      sql`SELECT month::text FROM bill_months WHERE bill_id = ${card}::uuid AND skipped`,
    );
    return rows;
  };

  const saldo = async (user: Session): Promise<unknown> =>
    (await user.get(`/api/months/${todaySaoPaulo().slice(0, 7)}`)).body.balance_today;

  const totalOf = async (user: Session, card: string, value: string): Promise<unknown> =>
    (await user.get(`/api/months/${value}/faturas/${card}`)).body.total;

  const settledAt500 = async (email?: string): Promise<[Session, string, Row]> => {
    const user = await openedOn("2026-11-01", email);
    const card = await c6(user);
    const purchase = await buy(user, card, "2026-11-02", "500");
    await settleOn(user, "2026-11-16");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
    return [user, card, purchase];
  };

  it("sol295_a_late_purchase_raises_a_full_payment", async () => {
    const [ana, card, first] = await settledAt500();

    const late = await buy(ana, card, "2026-11-03", "20");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "520.00"]]);
    expect(await saldo(ana)).toBe("480.00");

    await edit(ana, late, { amount: "5" });
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "505.00"]]);

    await edit(ana, late, { date: "2026-11-06" });
    expect(await paymentsOf(card), "moved to an open fatura").toEqual([["2026-11-15", "500.00"]]);
    await edit(ana, late, { date: "2026-11-03" });
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "505.00"]]);

    await remove(ana, late);
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);

    await remove(ana, first);
    expect(await paymentsOf(card)).toEqual([]);
    expect(await saldo(ana)).toBe("1000.00");
  });

  it("sol295_a_late_purchase_in_an_empty_past_cycle_books_it", async () => {
    const ana = await openedOn("2026-11-01");
    const card = await c6(ana);
    await settleOn(ana, "2026-11-16");

    await buy(ana, card, "2026-11-03", "20");

    expect(await paymentsOf(card)).toEqual([["2026-11-15", "20.00"]]);
    expect(await saldo(ana)).toBe("980.00");
  });

  it("sol295_a_purchase_in_an_open_fatura_books_nothing", async () => {
    const ana = await openedOn("2026-11-01");
    const card = await c6(ana);
    onDay("2026-11-14");

    await buy(ana, card, "2026-11-03", "20");

    expect(await paymentsOf(card)).toEqual([]);
  });

  it("sol295_a_part_paid_fatura_never_follows", async () => {
    const ana = await openedOn("2026-11-01");
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await pay(ana, card, "2026-11", "2026-11-14", "300");
    await settleOn(ana, "2026-11-16");

    await buy(ana, card, "2026-11-03", "20");
    expect(await paymentsOf(card)).toEqual([["2026-11-14", "300.00"]]);
    expect(await totalOf(ana, card, "2026-12")).toBe("220.00");

    await settleOn(ana, "2026-12-16");
    await buy(ana, card, "2026-11-04", "10");
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-14", "300.00"],
      ["2026-12-15", "230.00"],
    ]);
  });

  it("sol295_moving_a_purchase_between_cards_moves_both_payments", async () => {
    const ana = await openedOn("2026-11-01");
    const from = await c6(ana);
    const to = await c6(ana, "Nubank");
    await buy(ana, from, "2026-11-02", "500");
    await buy(ana, to, "2026-11-02", "100");
    const moved = await buy(ana, from, "2026-11-03", "50");
    await settleOn(ana, "2026-11-16");
    expect(await paymentsOf(from)).toEqual([["2026-11-15", "550.00"]]);

    await edit(ana, moved, { card_id: to });

    expect(await paymentsOf(from)).toEqual([["2026-11-15", "500.00"]]);
    expect(await paymentsOf(to)).toEqual([["2026-11-15", "150.00"]]);
    expect(await saldo(ana)).toBe("350.00");
  });

  it("sol295_parcelas_across_settled_and_open_faturas_raise_only_the_settled", async () => {
    const [ana, card] = await settledAt500();
    await settleOn(ana, "2026-12-16");

    const first = await buy(ana, card, "2026-11-03", "90", { installments: 3 });

    expect(await paymentsOf(card)).toEqual([
      ["2026-11-15", "530.00"],
      ["2026-12-15", "30.00"],
    ]);
    expect(await totalOf(ana, card, "2027-01")).toBe("30.00");

    await edit(ana, first, { amount: "40" }, "all");
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-15", "540.00"],
      ["2026-12-15", "40.00"],
    ]);
  });

  it("sol295_a_shorter_series_lowers_the_payment_of_the_card_its_last_member_is_on", async () => {
    const ana = await openedOn("2026-11-01");
    const card = await c6(ana);
    const other = await c6(ana, "Nubank");
    const first = await buy(ana, card, "2026-11-02", "30", { repeat_months: 3 });
    await edit(ana, await only(ana, "2027-01"), { card_id: other });
    await pay(ana, other, "2027-01", "2026-11-01", "30");

    await edit(ana, first, { repeat_months: 2 });

    expect(await paymentsOf(other)).toEqual([]);
  });

  it("sol295_a_period_delete_lowers_the_payment", async () => {
    const ana = await openedOn("2026-10-01");
    const card = await c6(ana);
    await buy(ana, card, "2026-10-20", "100");
    await buy(ana, card, "2026-11-02", "400");
    await settleOn(ana, "2026-11-16");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);

    expect(await wipe(ana, "2026-10")).toBe(1);

    expect(await paymentsOf(card)).toEqual([["2026-11-15", "400.00"]]);
  });

  it("sol295_deleting_everything_then_retyping_books_the_past", async () => {
    const [ana, card] = await settledAt500();

    await wipe(ana, "all");
    expect(await paymentsOf(card)).toEqual([]);
    expect(await skipsOf(card)).toEqual([]);

    await buy(ana, card, "2026-11-02", "500");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
    expect(await totalOf(ana, card, "2026-12")).toBe("0.00");
  });

  it("sol295_a_deleted_fatura_payment_moves_into_the_next_full_one", async () => {
    const [ana, card] = await settledAt500();
    await buy(ana, card, "2026-11-06", "300");
    await settleOn(ana, "2026-12-16");
    expect(await saldo(ana)).toBe("200.00");
    const payment = (await month(ana, "2026-11")).find((entry) => entry.recurring_bill_id === card);

    await remove(ana, payment ?? {});

    expect(await paymentsOf(card)).toEqual([["2026-12-15", "800.00"]]);
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_a_refused_edit_leaves_the_payment_as_it_was", async () => {
    const [ana, card, purchase] = await settledAt500();
    expect((await ana.delete(`/api/bills/${card}`)).status).toBe(204);

    const refused = await ana.patch(uri(purchase), { amount: "600", open_ended: true });

    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
  });

  it("sol295_another_users_card_is_untouched", async () => {
    const [ana, card] = await settledAt500();
    const [bia, theirs] = await settledAt500("bia@example.com");

    await buy(ana, card, "2026-11-03", "20");
    const onTheirs = { date: "2026-11-03", amount: "20", kind: "daily", category_id: await categoryId(ana, "Mercado") };
    expect((await ana.post(TRANSACTIONS, { ...onTheirs, card_id: theirs })).status).toBe(422);
    await wipe(ana, "all");

    expect(await paymentsOf(theirs)).toEqual([["2026-11-15", "500.00"]]);
    expect(await saldo(bia)).toBe("500.00");
  });

  it("sol295_two_late_purchases_at_once_both_raise_the_payment", async () => {
    const [ana, card] = await settledAt500();
    const userId = String((await ana.get("/api/auth/me")).body.id);
    const lock = await holding("SELECT pg_advisory_xact_lock(hashtextextended('entries:' || $1::text, 0))", [userId]);

    await behind(lock, 2, Promise.all([buy(ana, card, "2026-11-03", "20"), buy(ana, card, "2026-11-04", "30")]));

    expect(await paymentsOf(card)).toEqual([["2026-11-15", "550.00"]]);
    expect(await totalOf(ana, card, "2026-11")).toBe("550.00");
  });

  it("sol295_a_purchase_put_on_a_card_and_deleted_at_once_leaves_the_payment_equal_to_the_total", async () => {
    const [ana, card] = await settledAt500();
    const plain = await spend(ana, "2026-11-03", "20", "Mercado");
    const userId = String((await ana.get("/api/auth/me")).body.id);
    const lock = await holding("SELECT 1 FROM settings WHERE user_id = $1::uuid FOR UPDATE", [userId]);

    const [, deleted] = await behind(
      lock,
      2,
      Promise.all([ana.patch(uri(plain), { card_id: card }), ana.delete(uri(plain))]),
    );

    expect(deleted.status).toBe(204);
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
  });

  it("sol295_at_the_entry_ceiling_a_full_payment_still_rises_and_an_unbooked_one_carries", async () => {
    const [ana, card] = await settledAt500();
    const empty = await c6(ana, "Nubank");
    await settleOn(ana, "2026-12-16");
    await buy(ana, empty, "2026-11-06", "70");
    expect(await paymentsOf(empty)).toEqual([["2026-12-15", "70.00"]]);
    const plain = await spend(ana, "2026-11-03", "1", "Mercado");
    await fillTo(ana, plain, CEILING - 2);

    await buy(ana, card, "2026-11-03", "20");
    await buy(ana, empty, "2026-11-03", "30");

    expect(await count(ana, "all")).toBe(CEILING);
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "520.00"]]);
    expect(await paymentsOf(empty)).toEqual([["2026-12-15", "100.00"]]);
  });

  it("sol295_an_entry_without_a_card_reads_no_ledger", async () => {
    const [ana, card] = await settledAt500();
    const query = vi.spyOn(Client.prototype, "query");
    onTestFinished(() => {
      query.mockRestore();
    });
    const ledgerQueries = () =>
      query.mock.calls.filter((call) => JSON.stringify(call[0]).includes("card_id = ANY")).length;

    await spend(ana, "2026-11-03", "20", "Mercado");
    expect(ledgerQueries()).toBe(0);

    await buy(ana, card, "2026-11-03", "20");
    expect(ledgerQueries()).toBe(2);
  });
});
