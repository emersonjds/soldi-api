import { sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { jsonRequest, type Session } from "../../../../../test/harness.ts";
import { addMonths, firstOf, monthEnd } from "../../../../shared/calendar/calendar.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import { addDays, firstField, type Row, useTransactions } from "../../../transactions/__tests__/integration/helpers.ts";

const { db, send, anotherUser, categoryId, openAt, created, withdraw, createReserva } = useTransactions();

const CATEGORIES = "/api/reports/categories";

const log = async (user: Session, date: string, kind: string, amount: string, category: string) => {
  await created(user, { date, amount, kind, category_id: await categoryId(user, category) });
};

/** A future deposit is planned only as a series (SOLM-86): two monthly members into `Economia`. */
const plan = async (user: Session, date: string, amount: string) => {
  await created(user, {
    date,
    amount,
    kind: "bill",
    category_id: await categoryId(user, "Economia"),
    repeat_months: 2,
  });
};

const report = async (user: Session, month: string): Promise<Row> =>
  (await user.get(`${CATEGORIES}?month=${month}`)).body;

const savings = (user: Session, year: string) => user.get(`/api/reports/savings?year=${year}`);

const yearReport = (user: Session, year: string) => user.get(`/api/reports/year?year=${year}`);

const anonymous = async (url: string): Promise<number> =>
  (await send({ ...jsonRequest(url), method: "GET" })).statusCode;

const card = async (user: Session, name: string): Promise<string> => {
  const { status, body } = await user.post("/api/bills", {
    name,
    due_day: 10,
    closing_day: 3,
    category_id: await categoryId(user, "Cartão"),
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return String(body.id);
};

const spend = async (user: Session, cardId: string, date: string, amount: string) => {
  await created(user, { date, amount, kind: "daily", category_id: await categoryId(user, "Mercado"), card_id: cardId });
};

const pay = async (user: Session, bill: string, month: string, body: Row): Promise<Row> => {
  const { status, body: paid } = await user.post(`/api/bills/${bill}/pay?month=${month}`, body);
  expect(status, JSON.stringify(paid)).toBe(201);
  return paid;
};

/** SOL-295: a spend in a past cycle books its fatura on the due day. */
const booked = async (user: Session, cardId: string, month: string, amount: string): Promise<Row> => {
  const payment = (await user.list(`/api/transactions?month=${month}`)).find((row) => row.recurring_bill_id === cardId);
  expect(payment?.amount).toBe(amount);
  return payment ?? {};
};

const createCategory = async (user: Session, body: Row): Promise<string> => {
  const { status, body: category } = await user.post("/api/categories", body);
  expect(status, JSON.stringify(category)).toBe(201);
  return String(category.id);
};

const list = (value: unknown): Row[] => value as Row[];

const amounts = (rows: unknown, field: string): [unknown, unknown][] =>
  list(rows).map((row) => [row[field], row.amount ?? row.spent]);

const cents = (value: unknown): number => Number(String(value).replace(".", ""));

const centsOf = (rows: unknown): number => list(rows).reduce((total, row) => total + cents(row.amount), 0);

const monthOf = (year: Row, month: string): Row | undefined => list(year.months).find((row) => row.month === month);

const tenThousandEntries = async () => {
  await db().execute(sql`
    INSERT INTO transactions (user_id, date, amount, kind, category_id)
    SELECT u.id, DATE '2025-01-01' + (n % 365), 10, k.kind, c.id
    FROM users u CROSS JOIN generate_series(0, 9999) n
    CROSS JOIN LATERAL (SELECT (ARRAY['income', 'bill', 'daily'])[n % 3 + 1] AS kind,
                               (ARRAY['Salário', 'Economia', 'Mercado'])[n % 3 + 1] AS name) k
    JOIN categories c ON c.user_id = u.id AND c.name = k.name
    WHERE u.email = 'ana@example.com'`);
};

/** SOL-103's plan. */
const aYearOfEntries = async (user: Session) => {
  await openAt(user, "0", "2025-01-01");
  const reserva = await createReserva(user, {});
  await log(user, "2025-01-05", "income", "1000", "Salário");
  await log(user, "2025-03-05", "income", "1000", "Salário");
  await log(user, "2025-03-06", "income", "300", "Extra");
  await log(user, "2025-01-10", "bill", "400", "Aluguel");
  await log(user, "2025-03-10", "bill", "400", "Aluguel");
  await log(user, "2025-01-12", "daily", "50", "Mercado");
  await log(user, "2025-03-15", "bill", "200", "Reserva");
  await withdraw(user, reserva, "2025-03-20", "50");
  const porto = await card(user, "Porto");
  await spend(user, porto, "2025-01-20", "30");
  await spend(user, porto, "2025-03-02", "120");
  await booked(user, porto, "2025-02", "30.00");
};

describe("GET /api/reports/categories", () => {
  it("rule_1_the_month_by_category_against_the_previous_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2026-10-01");
    await openAt(bia, "0", "2026-10-01");
    await log(ana, "2026-10-31", "daily", "700", "Mercado");
    await log(ana, "2026-10-01", "daily", "60", "Mercado");
    await log(ana, "2026-11-01", "daily", "400", "Mercado");
    await log(ana, "2026-11-30", "daily", "500", "Mercado");
    await log(ana, "2026-11-10", "daily", "300", "Comer fora");
    await log(ana, "2026-11-05", "bill", "2259.56", "Aluguel");
    await log(ana, "2026-11-05", "income", "5000", "Salário");
    await log(ana, "2026-12-01", "daily", "99", "Mercado");
    await log(bia, "2026-11-02", "daily", "50", "Mercado");
    const market = await categoryId(ana, "Mercado");
    const alimentacao = await categoryId(ana, "Alimentação");

    const { status, body } = await ana.get(`${CATEGORIES}?month=2026-11`);

    expect(status, JSON.stringify(body)).toBe(200);
    expect([body.month, body.spent_total, body.income_total]).toEqual(["2026-11", "3459.56", "5000.00"]);
    const outflow = list(body.spending);
    expect(outflow.map((row) => row.name)).toEqual(["Aluguel", "Mercado", "Comer fora"]);
    expect(outflow[1]).toEqual({
      category_id: market,
      name: "Mercado",
      icon: "shopping-cart",
      color: "cat-1",
      kind: "daily",
      parent_id: alimentacao,
      amount: "900.00",
      pct: "26.0",
      previous_amount: "760.00",
      delta_pct: "18.4",
    });
    expect([outflow[2]?.pct, outflow[2]?.previous_amount, outflow[2]?.delta_pct]).toEqual(["8.7", "0.00", null]);
    expect([list(body.income)[0]?.name, list(body.income)[0]?.pct]).toEqual(["Salário", "100.0"]);

    const theirs = await report(bia, "2026-11");
    expect(theirs.spent_total).toBe("50.00");
    expect(list(theirs.spending)[0]?.delta_pct).toBeNull();
  });

  it("an_empty_month_has_empty_groups", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get(`${CATEGORIES}?month=2030-01`);

    expect(status).toBe(200);
    expect(body).toEqual({
      month: "2030-01",
      spent_total: "0.00",
      income_total: "0.00",
      saved: "0.00",
      spending: [],
      income: [],
      groups: [],
    });
  });

  it("para_onde_vai_leaves_out_entries_before_the_opening_date", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-11-01");
    await log(ana, "2026-11-05", "daily", "70", "Mercado");
    await log(ana, "2026-11-12", "daily", "30", "Mercado");
    await openAt(ana, "0", "2026-11-10");

    const { status, body } = await ana.get(`${CATEGORIES}?month=2026-11`);

    expect(status, JSON.stringify(body)).toBe(200);
    expect([body.spent_total, list(body.spending)[0]?.amount]).toEqual(["30.00", "30.00"]);
  });

  it("a_bad_month_is_422_none_is_400_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get(`${CATEGORIES}?month=2026-13`);
    expect(status).toBe(422);
    expect(firstField(body)).toBe("month");
    expect((await user.get(CATEGORIES)).status).toBe(400);
    expect(await anonymous(`${CATEGORIES}?month=2026-11`)).toBe(401);
  });

  it("subcategories_add_up_in_their_parents_group", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-10-01");
    const gasto = await categoryId(ana, "Gasto");
    const moveis = await createCategory(ana, { name: "Móveis", kind: "daily", parent_id: gasto });
    const decoracao = await createCategory(ana, { name: "Decoração", kind: "daily", parent_id: gasto });
    await log(ana, "2026-11-02", "daily", "100", "Gasto");
    await log(ana, "2026-11-03", "daily", "60", "Móveis");
    await log(ana, "2026-11-04", "daily", "40", "Decoração");
    await log(ana, "2026-11-05", "daily", "200", "Mercado");
    await log(ana, "2026-10-05", "daily", "50", "Móveis");
    const mercado = await categoryId(ana, "Mercado");

    const { status, body } = await ana.get(`${CATEGORIES}?month=2026-11`);

    expect(status, JSON.stringify(body)).toBe(200);
    const moveisShare = list(body.spending)[2];
    expect([moveisShare?.name, moveisShare?.parent_id, moveisShare?.pct]).toEqual(["Móveis", gasto, "15.0"]);
    const groups = list(body.groups);
    expect(groups[1]).toEqual({
      category_id: gasto,
      name: "Gasto",
      icon: "wallet",
      color: "cat-2",
      kind: "daily",
      amount: "200.00",
      pct: "50.0",
      previous_amount: "50.00",
      delta_pct: "300.0",
      children: [moveis, decoracao],
    });
    expect([groups[0]?.name, groups[0]?.children]).toEqual(["Alimentação", [mercado]]);
    expect(groups).toHaveLength(2);
  });

  it("a_mixed_group_sums_both_outflow_kinds_and_reports_its_own_kind", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-10-01");
    const moto = await createCategory(ana, { name: "Moto", kind: "bill", color: "cat-16" });
    const prestacao = await createCategory(ana, { name: "Prestação", kind: "bill", parent_id: moto });
    const gasolina = await createCategory(ana, { name: "Gasolina", kind: "daily", parent_id: moto });
    await log(ana, "2026-11-02", "daily", "300", "Gasolina");
    await log(ana, "2026-11-03", "bill", "100", "Prestação");

    const { status, body } = await ana.get(`${CATEGORIES}?month=2026-11`);

    expect(status, JSON.stringify(body)).toBe(200);
    const groups = list(body.groups);
    expect(groups).toHaveLength(1);
    expect([groups[0]?.name, groups[0]?.kind, groups[0]?.amount, groups[0]?.children]).toEqual([
      "Moto",
      "bill",
      "400.00",
      [gasolina, prestacao],
    ]);
  });

  it("d28_para_onde_vai_counts_card_spends_in_their_categories_and_not_the_fatura", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-10-01");
    const bia = await anotherUser("bia@example.com");
    await openAt(bia, "0", "2026-10-01");
    const porto = await card(ana, "Porto");
    const { status, body: luz } = await ana.post("/api/bills", {
      name: "Luz",
      amount: "100",
      due_day: 5,
      category_id: await categoryId(ana, "Luz"),
    });
    expect(status, JSON.stringify(luz)).toBe(201);
    await spend(ana, porto, "2026-10-20", "30");
    await spend(ana, porto, "2026-11-02", "50");
    await booked(ana, porto, "2026-11", "80.00");
    await pay(ana, String(luz.id), "2026-11", { date: "2026-11-05" });
    await log(bia, "2026-11-03", "bill", "900", "Cartão");

    const november = await report(ana, "2026-11");
    const october = await report(ana, "2026-10");

    expect(amounts(november.spending, "name")).toEqual([
      ["Luz", "100.00"],
      ["Mercado", "50.00"],
    ]);
    expect(november.spent_total).toBe("150.00");
    expect(amounts(october.spending, "name")).toEqual([["Mercado", "30.00"]]);
  });

  it("d28_an_archived_cards_payment_stays_out_of_para_onde_vai", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-11-01");
    const porto = await card(ana, "Porto");
    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);
    await pay(ana, porto, "2026-11", { date: "2026-11-10", amount: "52" });

    const november = await report(ana, "2026-11");

    expect([november.spending, november.spent_total]).toEqual([[], "0.00"]);
  });
});

describe("a bill paid in another month (SOL-290)", () => {
  it("sol290_month_totals_and_reports_count_a_payment_on_its_date", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-12-01");
    const { body: bill } = await ana.post("/api/bills", {
      name: "Luz",
      amount: "100",
      due_day: 28,
      variable: true,
      category_id: await categoryId(ana, "Aluguel"),
    });
    await pay(ana, String(bill.id), "2026-12", { date: "2027-01-04" });
    const spent = async (month: string) => {
      const { totals } = (await ana.get(`/api/months/${month}`)).body;
      return [(totals as Row).spent, (await report(ana, month)).spent_total];
    };

    expect(await spent("2026-12")).toEqual(["0.00", "0.00"]);
    expect(await spent("2027-01")).toEqual(["100.00", "100.00"]);
  });
});

describe("GET /api/reports/savings", () => {
  it("the_savings_year_matches_each_month_view_and_only_the_callers_entries", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2025-03-01");
    await openAt(bia, "0", "2025-01-01");
    const reserva = await createReserva(ana, {});
    await log(ana, "2025-03-10", "bill", "999", "Economia");
    await log(ana, "2025-03-10", "income", "999", "Salário");
    await openAt(ana, "0", "2025-03-15");
    await log(ana, "2025-03-20", "income", "5000", "Salário");
    await log(ana, "2025-03-20", "bill", "500", "Reserva");
    await log(ana, "2025-03-21", "bill", "100.55", "Economia");
    await log(ana, "2025-03-21", "bill", "1000", "Aluguel");
    await log(ana, "2025-03-22", "daily", "50", "Mercado");
    await withdraw(ana, reserva, "2025-03-25", "200");
    await log(ana, "2025-06-10", "bill", "100", "Reserva");
    await log(ana, "2025-06-30", "income", "1000", "Salário");
    await withdraw(ana, reserva, "2025-06-30", "300");
    await log(ana, "2025-12-31", "bill", "10", "Economia");
    await log(bia, "2025-03-20", "bill", "777", "Economia");
    await log(bia, "2025-03-20", "income", "1", "Salário");

    const { status, body: year } = await savings(ana, "2025");

    expect(status, JSON.stringify(year)).toBe(200);
    const months = list(year.months);
    expect(months.map((month) => month.month)).toEqual([
      "2025-12",
      "2025-11",
      "2025-10",
      "2025-09",
      "2025-08",
      "2025-07",
      "2025-06",
      "2025-05",
      "2025-04",
      "2025-03",
    ]);
    expect(months.every((month) => month.forecast === false)).toBe(true);
    const month = (
      value: string,
      income: string,
      deposited: string,
      withdrawn: string,
      saved: string,
      rate: unknown,
    ) => ({
      month: value,
      income,
      deposited,
      withdrawn,
      saved,
      rate_pct: rate,
      forecast: false,
      note: null,
    });
    expect(months[9]).toEqual(month("2025-03", "5000.00", "600.55", "200.00", "400.55", "8.0"));
    expect(months[6]).toEqual(month("2025-06", "1000.00", "100.00", "300.00", "-200.00", "-20.0"));
    expect(months[0]).toEqual(month("2025-12", "0.00", "10.00", "0.00", "10.00", null));
    expect(months[7]).toEqual(month("2025-05", "0.00", "0.00", "0.00", "0.00", null));
    expect([
      year.year,
      year.income_total,
      year.saved_total,
      year.deposited_total,
      year.withdrawn_total,
      year.rate_pct,
    ]).toEqual([2025, "6000.00", "210.55", "710.55", "500.00", "3.5"]);
    for (const row of months) {
      const { body: view } = await ana.get(`/api/months/${String(row.month)}`);
      const totals = view.totals as Row;
      const viewSavings = view.savings as Row;
      expect([totals.income, viewSavings.saved, viewSavings.rate_pct], String(row.month)).toEqual([
        row.income,
        row.saved,
        row.rate_pct,
      ]);
    }

    const { body: theirs } = await savings(bia, "2025");
    expect(list(theirs.months)).toHaveLength(12);
    expect([theirs.saved_total, theirs.deposited_total, theirs.withdrawn_total, theirs.income_total]).toEqual([
      "777.00",
      "777.00",
      "0.00",
      "1.00",
    ]);
  });

  it("the_current_year_runs_to_december_with_later_months_a_forecast_out_of_the_totals", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const today = todaySaoPaulo();
    const year = today.slice(0, 4);
    const thisMonth = today.slice(0, 7);
    const last = monthEnd(today);
    const next = addDays(last, 1);
    await openAt(ana, "0", `${year}-01-01`);
    await openAt(bia, "0", `${year}-01-01`);
    await log(ana, last, "income", "1000", "Salário");
    await log(ana, today, "bill", "100", "Economia");
    await plan(ana, next, "500");
    await log(ana, next, "income", "500", "Salário");
    await plan(bia, next, "777");

    const { status, body } = await savings(ana, year);

    expect(status, JSON.stringify(body)).toBe(200);
    const months = list(body.months);
    expect(months).toHaveLength(12);
    expect(months[0]?.month).toBe(`${year}-12`);
    for (const row of months) expect(row.forecast, String(row.month)).toBe(String(row.month) > thisMonth);
    expect(monthOf(body, thisMonth)).toEqual({
      month: thisMonth,
      income: "1000.00",
      deposited: "100.00",
      withdrawn: "0.00",
      saved: "100.00",
      rate_pct: "10.0",
      forecast: false,
      note: null,
    });
    // In December next month belongs to next year, so this year must not list it.
    if (next.slice(0, 4) === year) {
      expect(monthOf(body, next.slice(0, 7))).toEqual({
        month: next.slice(0, 7),
        income: "500.00",
        deposited: "500.00",
        withdrawn: "0.00",
        saved: "500.00",
        rate_pct: "100.0",
        forecast: true,
        note: null,
      });
    } else {
      expect(monthOf(body, next.slice(0, 7))).toBeUndefined();
    }
    expect([body.income_total, body.saved_total, body.rate_pct]).toEqual(["1000.00", "100.00", "10.0"]);
  });

  it("a_year_before_the_opening_or_after_today_is_empty", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-06-10");

    for (const year of ["2024", "2100"]) {
      const { status, body } = await savings(ana, year);
      expect(status).toBe(200);
      expect(body).toEqual({
        year: Number(year),
        income_total: "0.00",
        deposited_total: "0.00",
        withdrawn_total: "0.00",
        saved_total: "0.00",
        rate_pct: null,
        target: null,
        months: [],
      });
    }
  });

  it("a_bad_year_is_422_none_is_400_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");

    for (const bad of ["1999", "2101", "abc", "20.5"]) {
      const { status, body } = await savings(user, bad);
      expect(status, bad).toBe(422);
      expect(firstField(body)).toBe("year");
    }
    expect((await user.get("/api/reports/savings")).status).toBe(400);
    expect(await anonymous("/api/reports/savings?year=2026")).toBe(401);
  });

  it("ten_thousand_entries_in_a_year_come_back_in_twelve_rows", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-01-01");
    await tenThousandEntries();

    const started = performance.now();
    const { status, body } = await savings(ana, "2025");
    const elapsed = performance.now() - started;

    expect(status, JSON.stringify(body)).toBe(200);
    expect(list(body.months)).toHaveLength(12);
    expect([body.income_total, body.saved_total]).toEqual(["33340.00", "33330.00"]);
    expect(elapsed).toBeLessThan(1000);
  });

  it("p5_the_savings_year_carries_the_target_on_the_summarys_totals", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2025-01-01");
    await log(ana, "2025-03-05", "income", "64482.80", "Salário");
    await log(ana, "2025-03-06", "bill", "5416.53", "Economia");
    await bia.patch("/api/settings", { savings_target_pct: "50" });

    const { status, body: year } = await savings(ana, "2025");
    expect(status, JSON.stringify(year)).toBe(200);
    expect(year.target).toBeNull();

    await ana.patch("/api/settings", { savings_target_pct: "20" });
    expect((await savings(ana, "2025")).body.target).toEqual({
      pct: "20.00",
      amount: "12896.56",
      remaining: "7480.03",
      progress_pct: "42.0",
      done: false,
    });
    const beforeOpening = await savings(ana, "2024");
    expect(beforeOpening.status, JSON.stringify(beforeOpening.body)).toBe(200);
    expect(beforeOpening.body.target).toBeNull();
  });
});

describe("GET /api/reports/year", () => {
  it("the_year_counts_gastos_by_purchase_date_without_deposits_or_faturas", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await aYearOfEntries(ana);
    const casa = await categoryId(ana, "Casa");
    const colecoes = await createCategory(ana, { name: "Coleções", kind: "daily", color: "cat-14" });
    const bonus = await createCategory(ana, { name: "Bônus", kind: "income", color: "cat-15" });
    await createCategory(ana, { name: "Faxina", kind: "daily", parent_id: casa });
    await createCategory(ana, { name: "Gibis", kind: "daily", parent_id: colecoes });
    await log(ana, "2025-03-12", "daily", "100", "Faxina");
    await log(ana, "2025-01-15", "daily", "60", "Gibis");
    await log(ana, "2025-03-07", "income", "200", "Bônus");
    for (const archived of [colecoes, bonus]) {
      expect((await ana.delete(`/api/categories/${archived}`)).status).toBe(204);
    }
    await openAt(bia, "0", "2025-01-01");
    await log(bia, "2025-03-10", "bill", "777", "Aluguel");
    await log(bia, "2025-01-05", "income", "1", "Salário");
    await log(bia, "2025-02-10", "daily", "9", "Mercado");
    await spend(bia, await card(bia, "Porto"), "2025-03-02", "3");

    const { status, body } = await yearReport(ana, "2025");

    expect(status, JSON.stringify(body)).toBe(200);
    expect([body.year, body.first_month, body.last_month]).toEqual([2025, "2025-01", "2025-12"]);
    expect(body.totals).toEqual({ income: "2500.00", spent: "1160.00", saved: "150.00", performance: "1190.00" });
    expect(amounts(body.top_months, "month")).toEqual([
      ["2025-03", "620.00"],
      ["2025-01", "540.00"],
    ]);
    expect(amounts(body.spending, "name")).toEqual([
      ["Casa", "900.00"],
      ["Alimentação", "200.00"],
      ["Coleções", "60.00"],
    ]);
    expect(list(body.spending).map((group) => group.pct)).toEqual(["77.6", "17.2", "5.2"]);
    expect(list(body.spending)[0]?.category_id).toBe(casa);
    expect(amounts(body.income, "name")).toEqual([
      ["Salário", "2000.00"],
      ["Extra", "300.00"],
      ["Bônus", "200.00"],
    ]);
    expect([centsOf(body.spending), centsOf(body.income)]).toEqual([116_000, 250_000]);
    expect([body.card_spent, body.card_pct]).toEqual(["150.00", "12.9"]);
    expect(amounts(body.cards, "name")).toEqual([["Porto", "150.00"]]);

    const { body: theirs } = await yearReport(bia, "2025");
    const theirTotals = theirs.totals as Row;
    expect([theirTotals.spent, theirTotals.income]).toEqual(["789.00", "1.00"]);
    expect(amounts(theirs.cards, "name")).toEqual([["Porto", "3.00"]]);
  });

  it("a_past_year_matches_economia_do_ano", async () => {
    const ana = await anotherUser("ana@example.com");
    await aYearOfEntries(ana);

    const { body } = await yearReport(ana, "2025");
    const { body: economia } = await savings(ana, "2025");

    const totals = body.totals as Row;
    expect([totals.income, totals.saved]).toEqual([economia.income_total, economia.saved_total]);
    expect([totals.income, totals.saved]).toEqual(["2300.00", "150.00"]);
  });

  it("the_current_year_counts_up_to_the_end_of_todays_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const today = todaySaoPaulo();
    const year = today.slice(0, 4);
    const last = monthEnd(today);
    await openAt(ana, "0", `${year}-01-01`);
    await log(ana, last, "daily", "100", "Mercado");
    if (today.slice(5, 7) !== "12") await log(ana, addDays(last, 1), "daily", "500", "Mercado");

    const { status, body } = await yearReport(ana, year);

    expect(status, JSON.stringify(body)).toBe(200);
    expect((body.totals as Row).spent).toBe("100.00");
    expect([body.first_month, body.last_month]).toEqual([`${year}-01`, today.slice(0, 7)]);
  });

  it("a_year_report_before_the_opening_or_after_today_is_empty", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-06-10");

    for (const year of ["2024", "2100"]) {
      const { status, body } = await yearReport(ana, year);
      expect(status).toBe(200);
      expect(body).toEqual({
        year: Number(year),
        first_month: null,
        last_month: null,
        totals: { income: "0.00", spent: "0.00", saved: "0.00", performance: "0.00" },
        top_months: [],
        spending: [],
        income: [],
        card_spent: "0.00",
        card_pct: null,
        cards: [],
      });
    }
  });

  it("a_bad_year_report_is_422_none_is_400_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");

    for (const bad of ["1999", "abcd"]) {
      const { status, body } = await yearReport(user, bad);
      expect(status, bad).toBe(422);
      expect(firstField(body)).toBe("year");
    }
    expect((await user.get("/api/reports/year")).status).toBe(400);
    expect(await anonymous("/api/reports/year?year=2026")).toBe(401);
  });

  it("ten_thousand_entries_make_a_year_report_in_under_a_second", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-01-01");
    await tenThousandEntries();

    const started = performance.now();
    const { status, body } = await yearReport(ana, "2025");
    const elapsed = performance.now() - started;

    expect(status, JSON.stringify(body)).toBe(200);
    expect(list(body.top_months)).toHaveLength(3);
    const totals = body.totals as Row;
    expect([totals.spent, totals.income, totals.saved]).toEqual(["33330.00", "33340.00", "33330.00"]);
    expect(elapsed).toBeLessThan(1000);
  });

  it("an_archived_cards_spends_stay_in_the_year", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-01-01");
    const porto = await card(ana, "Porto");
    await spend(ana, porto, "2025-05-20", "70");
    await booked(ana, porto, "2025-06", "70.00");
    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);

    const { body } = await yearReport(ana, "2025");

    expect(body.cards).toEqual([{ card_id: porto, name: "Porto", amount: "70.00" }]);
    expect([body.card_pct, (body.totals as Row).spent]).toEqual(["100.0", "70.00"]);
    expect(amounts(body.spending, "name")).toEqual([["Alimentação", "70.00"]]);
  });

  it("a_fatura_payment_edited_to_diario_or_entrada_never_counts", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-01-01");
    const porto = await card(ana, "Porto");
    await spend(ana, porto, "2025-01-20", "30");
    const paid = await booked(ana, porto, "2025-02", "30.00");
    // The API refuses these edits since SOL-113; the year must hold even if a row got there.
    const force = async (kind: string, category: string) => {
      await db().execute(
        sql`UPDATE transactions SET kind = ${kind}, category_id = ${category}::uuid WHERE id = ${String(paid.id)}::uuid`,
      );
    };
    const mercado = await categoryId(ana, "Mercado");
    const refused = await ana.patch(`/api/transactions/${String(paid.id)}`, { kind: "daily", category_id: mercado });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    await force("daily", mercado);
    const { body: asDaily } = await yearReport(ana, "2025");

    expect((asDaily.totals as Row).spent).toBe("30.00");
    expect(amounts(asDaily.top_months, "month")).toEqual([["2025-01", "30.00"]]);
    expect(centsOf(asDaily.spending)).toBe(cents((asDaily.totals as Row).spent));

    await force("income", await categoryId(ana, "Salário"));
    const { body: asIncome } = await yearReport(ana, "2025");

    expect((asIncome.totals as Row).spent).toBe("30.00");
    expect(centsOf(asIncome.income)).toBe(cents((asIncome.totals as Row).income));
    const { body: economia } = await savings(ana, "2025");
    expect(monthOf(economia, "2025-02")?.income, JSON.stringify(economia)).toBe("0.00");
  });

  it("an_entrada_under_resgate_without_a_cofrinho_lowers_guardado_on_every_screen", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2025-01-01");
    await log(ana, "2025-03-05", "income", "6000.00", "Salário");
    await log(ana, "2025-03-06", "bill", "500.00", "Economia");
    await log(ana, "2025-03-07", "income", "120.00", "Salário");
    await db().execute(sql`
      UPDATE transactions t SET category_id = c.id FROM categories c
      WHERE c.user_id = t.user_id AND c.name = 'Resgate' AND t.amount = 120`);

    const { body: month } = await ana.get("/api/months/2025-03");
    const { body: year } = await yearReport(ana, "2025");
    const { body: economia } = await savings(ana, "2025");

    const monthTotals = month.totals as Row;
    const yearTotals = year.totals as Row;
    expect([monthTotals.income, monthTotals.saved].map(cents), JSON.stringify(month)).toEqual([600_000, 38_000]);
    expect([yearTotals.income, yearTotals.saved].map(cents)).toEqual([600_000, 38_000]);
    const march = monthOf(economia, "2025-03");
    expect([march?.income, march?.withdrawn, march?.saved].map(cents), JSON.stringify(economia)).toEqual([
      600_000, 12_000, 38_000,
    ]);
  });
});

describe("reports: one Gastos and one Guardado on every screen", () => {
  /** SOL-174 section 5. */
  it("sol_174_one_gastos_and_one_guardado_on_mes_meu_ano_and_para_onde_vai", async () => {
    vi.stubEnv("SOLDI_TEST_CLOCK", "1");
    vi.stubEnv("SOLDI_TODAY", "2026-10-26");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "5000", "2026-09-01");
    await openAt(bia, "0", "2026-09-01");
    const porto = await card(ana, "Porto");
    const reserva = await createReserva(ana, {});
    const contas: string[] = [];
    for (const [name, amount, dueDay] of [
      ["Luz", "200", 15],
      ["Internet", "120", 25],
    ] as const) {
      const { status, body: conta } = await ana.post("/api/bills", {
        name,
        amount,
        due_day: dueDay,
        category_id: await categoryId(ana, name),
      });
      expect(status, JSON.stringify(conta)).toBe(201);
      contas.push(String(conta.id));
    }
    await created(ana, {
      date: "2026-09-28",
      amount: "450.00",
      kind: "daily",
      category_id: await categoryId(ana, "Lazer"),
      card_id: porto,
    });
    await log(ana, "2026-10-03", "daily", "250.40", "Mercado");
    await log(ana, "2026-10-05", "income", "6000.00", "Salário");
    await log(ana, "2026-10-06", "bill", "500.00", "Reserva");
    await booked(ana, porto, "2026-10", "450.00");
    await pay(ana, String(contas[0]), "2026-10", { date: "2026-10-14", amount: "187.35" });
    await withdraw(ana, reserva, "2026-10-18", "120.00");
    await log(ana, "2026-10-20", "daily", "32.50", "Mercado");
    await log(ana, "2026-10-27", "daily", "80.00", "Farmácia");
    await log(bia, "2026-10-03", "daily", "999.00", "Mercado");

    const { body: month } = await ana.get("/api/months/2026-10");
    const { body: september } = await ana.get("/api/months/2026-09");
    const spending = await report(ana, "2026-10");
    const { body: year } = await yearReport(ana, "2026");

    const totals = month.totals as Row;
    const monthSavings = month.savings as Row;
    expect(
      [totals.spent, totals.saved, totals.income, totals.performance, monthSavings.saved].map(cents),
      JSON.stringify(totals),
    ).toEqual([55_025, 38_000, 600_000, 506_975, 38_000]);
    expect(cents((september.totals as Row).spent)).toBe(45_000);
    expect([spending.spent_total, spending.saved].map(cents)).toEqual([55_025, 38_000]);
    expect(
      list(spending.groups)
        .filter((group) => group.kind !== "income")
        .map((group) => [group.name, cents(group.amount), group.pct]),
    ).toEqual([
      ["Alimentação", 28_290, "51.4"],
      ["Casa", 18_735, "34.0"],
      ["Saúde", 8_000, "14.5"],
    ]);
    const yearTotals = year.totals as Row;
    expect([yearTotals.spent, yearTotals.saved].map(cents), JSON.stringify(year)).toEqual([100_025, 38_000]);
    expect(amounts(year.top_months, "month")).toEqual([
      ["2026-10", "550.25"],
      ["2026-09", "450.00"],
    ]);
    expect(amounts(year.cards, "name")).toEqual([["Porto", "450.00"]]);
    expect([year.card_pct, monthSavings.rate_pct]).toEqual(["45.0", "6.3"]);

    const balanceOn = (view: Row, date: string): unknown => list(view.days).find((day) => day.date === date)?.balance;
    expect([
      balanceOn(september, "2026-09-30"),
      balanceOn(month, "2026-10-20"),
      balanceOn(month, "2026-10-31"),
    ]).toEqual(["5000.00", "9699.75", "9619.75"]);
    expect(cents(month.projected_balance), JSON.stringify(month)).toBe(961_975);

    const estimate = await ana.patch("/api/settings", { daily_estimate: "40.00", daily_estimate_on: true });
    expect(estimate.status).toBe(200);
    const { body: planned } = await ana.get("/api/months/2026-10");
    const plannedReport = await report(ana, "2026-10");
    const previsto = list(planned.days)
      .filter((day) => day.is_future === true)
      .map((day) => [day.date, day.previsto]);
    expect(previsto).toEqual(previsto.map(([date]) => [date, date === "2026-10-27" ? "0.00" : "40.00"]));
    expect(previsto).toHaveLength(5);
    const plannedDays = previsto.filter(([, amount]) => amount !== "0.00").length;
    expect(cents(planned.projected_balance)).toBe(cents(month.projected_balance) - 4_000 * plannedDays);
    expect(list(planned.days).map((day) => day.balance)).toEqual(list(month.days).map((day) => day.balance));
    expect([planned.totals, planned.savings, planned.balance_today]).toEqual([
      month.totals,
      month.savings,
      month.balance_today,
    ]);
    expect(plannedReport.spent_total).toBe(spending.spent_total);
  });

  /** SOL-187: a card parcelado counts one parcela per month, a conta parcelada its paid parcela, the fatura payment nothing. */
  it("sol_187_gastos_counts_one_parcela_per_month", async () => {
    const ana = await anotherUser("ana@example.com");
    // A past month whose previous month is in the same year; the sofá plan still ends after today.
    const thisMonth = firstOf(todaySaoPaulo());
    const shown = addMonths(thisMonth, thisMonth.slice(5, 7) === "02" ? -2 : -1);
    const [key, before] = [shown.slice(0, 7), addMonths(shown, -1).slice(0, 7)];
    await openAt(ana, "0", addMonths(shown, -2));
    const porto = await card(ana, "Porto");
    await created(ana, {
      date: `${before}-20`,
      amount: "12000.00",
      kind: "daily",
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
      installments: 10,
    });
    await spend(ana, porto, `${key}-08`, "300.00");
    const { status, body: sofa } = await ana.post("/api/bills", {
      name: "Sofá",
      amount: "500",
      due_day: 15,
      category_id: await categoryId(ana, "Luz"),
      installments: 6,
      last_month: addMonths(shown, 4),
    });
    expect(status, JSON.stringify(sofa)).toBe(201);
    await log(ana, `${key}-05`, "income", "6000.00", "Salário");
    await log(ana, `${key}-12`, "daily", "100.00", "Mercado");
    await booked(ana, porto, key, "1200.00");
    await pay(ana, String(sofa.id), key, { date: `${key}-15`, amount: "500.00" });

    const { body: month } = await ana.get(`/api/months/${key}`);
    const spending = await report(ana, key);
    const { body: year } = await yearReport(ana, shown.slice(0, 4));

    expect(cents((month.totals as Row).spent), JSON.stringify(month.totals)).toBe(210_000);
    expect(cents(spending.spent_total)).toBe(210_000);
    expect(amounts(year.top_months, "month").slice(0, 2)).toEqual([
      [key, "2100.00"],
      [before, "1200.00"],
    ]);
  });
});
