import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { Session } from "../../../../../test/harness.ts";
import { addMonths, firstOf, monthEnd, yearOf } from "../../../../shared/calendar/calendar.ts";
import { Money } from "../../../../shared/money/money.ts";
import { isCalendarDate, todaySaoPaulo } from "../../../../shared/today/today.ts";
import {
  firstField,
  horizonEnd,
  monthsAhead,
  type Row,
  slug,
  useTransactions,
} from "../../../transactions/__tests__/integration/helpers.ts";

const { db, send, anotherUser, categoryId, openAt, created } = useTransactions();

const today = (): string => todaySaoPaulo();
/** The year of the first December after today's month. */
const comingYear = (): number => yearOf(addMonths(firstOf(today()), 1));
const monthText = (first: string): string => first.slice(0, 7);
const monthUri = (month: string): string => `/api/months/${month}`;

const log = async (user: Session, date: string, kind: string, amount: string, category: string): Promise<Row> =>
  created(user, { date, amount, kind, category_id: await categoryId(user, category) });

const days = (month: Row): Row[] => month.days as Row[];

const balances = (month: Row, count: number): unknown[] =>
  days(month)
    .slice(0, count)
    .map((day) => day.balance);

const lastDay = (month: Row): Row => days(month).at(-1) ?? {};

const billsOf = (month: Row): Row[] => month.bills_of_month as Row[];

const field = (month: Row, key: string): Row => month[key] as Row;

const FORECAST = "/api/forecast";

const anonymous = async (method: "GET" | "PUT", url: string, payload?: Row): Promise<number> =>
  (await send({ method, url, ...(payload !== undefined && { payload }) })).statusCode;

const addBill = async (user: Session, name: string, amount: string, dueDay: number, category: string) => {
  const { status, body } = await user.post("/api/bills", {
    name,
    amount,
    due_day: dueDay,
    category_id: await categoryId(user, category),
  });
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};

const owingSince = async (date: string) => {
  await db().execute(sql`UPDATE recurring_bills SET active_since = ${date}::date`);
};

const view = async (user: Session, month: string): Promise<Row> => {
  const { status, body } = await user.get(monthUri(month));
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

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

const spend = async (user: Session, date: string, amount: string, cardId: string): Promise<Row> =>
  created(user, { date, amount, kind: "daily", category_id: await categoryId(user, "Mercado"), card_id: cardId });

const payCard = async (user: Session, cardId: string, month: string, date: string, amount: string) => {
  const { status, body } = await user.post(`/api/bills/${cardId}/pay?month=${month}`, { date, amount });
  expect(status, JSON.stringify(body)).toBe(201);
};

const faturas = (month: Row): unknown[][] =>
  billsOf(month).map((bill) => [bill.name, bill.amount, bill.due_date, bill.is_card === true, bill.paid === true]);

const row = (name: string, amount: string, due: string, paid: boolean): unknown[] => [name, amount, due, true, paid];

const notes = async (user: Session): Promise<[unknown, unknown][]> => {
  const { status, body } = await user.get("/api/reports/savings?year=2026");
  expect(status, JSON.stringify(body)).toBe(200);
  return (body.months as Row[]).filter((month) => month.note !== null).map((month) => [month.month, month.note]);
};

const rowsAndMonths = async (email: string): Promise<[number, number]> => {
  const { rows } = await db().execute<{ total: number; months: number }>(sql`
    SELECT count(*)::int AS total, count(DISTINCT date_trunc('month', t.date))::int AS months
    FROM transactions t JOIN users u ON u.id = t.user_id WHERE u.email = ${email}`);
  return [Number(rows[0]?.total), Number(rows[0]?.months)];
};

const fixoSalario = async (user: Session): Promise<Row> =>
  created(user, {
    date: today(),
    amount: "1000",
    kind: "income",
    category_id: await categoryId(user, "Salário"),
    open_ended: true,
  });

const subscription = async (user: Session, cardId: string): Promise<Row> =>
  created(user, {
    date: today(),
    amount: "30",
    kind: "daily",
    category_id: await categoryId(user, "Mercado"),
    card_id: cardId,
    open_ended: true,
  });

const due = (months: number): string => `${monthsAhead(months)}-10`;

const payFatura = async (user: Session, cardId: string, ahead: number) => {
  await payCard(user, cardId, monthsAhead(ahead), due(ahead), "30");
};

const cardSpends = async (user: Session, ahead: number): Promise<number> =>
  (await user.list(`/api/transactions?month=${monthsAhead(ahead)}`)).filter((entry) => entry.card_id !== null).length;

const twoCards = async (): Promise<[Session, Session, string, string]> => {
  const ana = await anotherUser("ana@example.com");
  const bia = await anotherUser("bia@example.com");
  const first = `${monthsAhead(0)}-01`;
  await openAt(ana, "0", first);
  await openAt(bia, "0", first);
  return [ana, bia, await card(ana, "Porto"), await card(bia, "Nubank")];
};

const faturaUri = (cardId: string, ahead: number): string => `/api/months/${monthsAhead(ahead)}/faturas/${cardId}`;

const totals = (fatura: Row): unknown[] => (fatura.ahead as Row[]).map((ahead) => ahead.total);

describe("GET /api/months/{month}", () => {
  it("the_sheets_first_days_come_back_with_balances_tiers_and_totals", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-01");
    await log(user, "2026-11-02", "income", "500", "Salário");
    await log(user, "2026-11-03", "bill", "300", "Aluguel");
    await log(user, "2026-11-03", "daily", "50", "Mercado");

    const { status, body: month } = await user.get(monthUri("2026-11"));

    expect(status, JSON.stringify(month)).toBe(200);
    expect(month.month).toBe("2026-11");
    expect(days(month)).toHaveLength(30);
    expect(balances(month, 4)).toEqual(["1000.00", "1500.00", "1150.00", "1150.00"]);
    const third = days(month)[2] ?? {};
    expect(third).toEqual({
      date: "2026-11-03",
      income: "0.00",
      withdrawn: "0.00",
      bills: "300.00",
      daily: "50.00",
      previsto: "0.00",
      balance: "1150.00",
      tier: "light_green",
      projected_balance: "1150.00",
      projected_tier: "light_green",
      is_today: third.is_today,
      is_future: third.is_future,
    });
    expect(month.totals).toEqual({ income: "500.00", spent: "350.00", saved: "0.00", performance: "150.00" });
    expect(month.projected_balance).toBe("1150.00");
    expect(month.projected_tier).toBe("light_green");
    expect(month.bills_of_month).toEqual([]);
    expect(month.savings).toEqual({ saved: "0.00", rate_pct: "0.0" });
    const december = await view(user, "2026-12");
    expect(balances(december, 1)).toEqual(["1150.00"]);
    expect(december.savings).toEqual({ saved: "0.00", rate_pct: null });
  });

  it("bills_under_economia_are_the_months_savings_and_still_leave_the_balance", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-10-01");
    const economia = await categoryId(user, "Economia");
    const { body: reserva } = await user.post("/api/categories", {
      name: "Reserva",
      kind: "bill",
      parent_id: economia,
    });
    expect(typeof reserva.id, JSON.stringify(reserva)).toBe("string");
    await log(user, "2026-11-02", "income", "3000", "Salário");
    await log(user, "2026-11-03", "bill", "300", "Reserva");
    await log(user, "2026-11-04", "bill", "100.55", "Economia");
    await log(user, "2026-11-04", "bill", "1000", "Aluguel");
    await log(user, "2026-10-31", "bill", "999", "Reserva");

    const month = await view(user, "2026-11");

    expect(field(month, "totals").saved).toBe("400.55");
    expect(field(month, "totals").spent).toBe("1000.00");
    expect(field(month, "totals").performance).toBe("1599.45");
    expect(month.savings).toEqual({ saved: "400.55", rate_pct: "13.4" });
  });

  it("saving_before_a_moved_opening_is_not_the_months_saving", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-01");
    await log(user, "2026-11-05", "bill", "500", "Economia");
    await openAt(user, "0", "2026-11-15");

    const month = await view(user, "2026-11");

    expect(field(month, "totals").spent).toBe("0.00");
    expect(field(month, "totals").saved).toBe("0.00");
  });

  it("a_new_entry_moves_todays_balance_and_tier", async () => {
    const user = await anotherUser("ana@example.com");
    const uri = monthUri(monthText(today()));

    const before = (await user.get(uri)).body;
    expect([before.balance_today, before.balance_today_tier]).toEqual(["0.00", "yellow"]);
    await log(user, today(), "income", "2500", "Salário");
    const after = (await user.get(uri)).body;
    expect([after.balance_today, after.balance_today_tier]).toEqual(["2500.00", "green"]);
    await log(user, today(), "daily", "600", "Mercado");
    const spent = (await user.get(uri)).body;
    expect([spent.balance_today, spent.balance_today_tier]).toEqual(["1900.00", "light_green"]);
    const todays = days(spent).filter((day) => day.is_today === true);
    expect(todays).toHaveLength(1);
    expect(todays[0]?.date).toBe(today());
    expect(todays[0]?.is_future).toBe(false);
  });

  it("a_month_before_the_opening_is_refused", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-20");

    const { status, body: problem } = await user.get(monthUri("2026-10"));

    expect(status).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:month-before-opening");
    expect(balances(await view(user, "2026-11"), 1)).toEqual(["1000.00"]);
  });

  it("only_the_callers_entries_count", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2026-11-01");
    await openAt(bia, "10", "2026-11-01");
    await log(ana, "2026-11-02", "income", "500", "Salário");

    const theirs = await view(bia, "2026-11");

    expect(balances(theirs, 2)).toEqual(["10.00", "10.00"]);
    expect(field(theirs, "totals").income).toBe("0.00");
    expect(balances(await view(ana, "2026-11"), 2)).toEqual(["0.00", "500.00"]);
  });

  it("a_bad_month_is_422_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");

    for (const month of ["2026-13", "2026-1", "november", "9999-12", "1999-12"]) {
      const { status, body: problem } = await user.get(monthUri(month));
      expect(status, month).toBe(422);
      expect(firstField(problem)).toBe("month");
    }
    expect(await anonymous("GET", monthUri("2026-11"))).toBe(401);
  });
});

describe("GET /api/months/{month}: bills", () => {
  it("rule_1_end_to_end_unpaid_then_paid_then_unpaid", async () => {
    const user = await anotherUser("ana@example.com");
    const month = monthsAhead(1);
    await openAt(user, "1000", `${month}-01`);
    const bill = await addBill(user, "Aluguel", "2259.56", 5, "Aluguel");
    await owingSince(`${month}-01`);
    const pay = `/api/bills/${String(bill.id)}/pay`;

    const { status, body: unpaid } = await user.get(monthUri(month));
    expect(status, JSON.stringify(unpaid)).toBe(200);
    expect(unpaid.bills_of_month).toEqual([
      {
        bill_id: bill.id,
        name: "Aluguel",
        icon: "key-round",
        color: "cat-6",
        amount: "2259.56",
        due_date: `${month}-05`,
        paid: false,
        payment_date: null,
        transaction_id: null,
        overdue: false,
        lands_on: `${month}-05`,
        is_card: false,
        installment: null,
        installments: null,
        variable: false,
        adjusted: false,
        skipped: false,
      },
    ]);
    expect(lastDay(unpaid).balance).toBe("1000.00");
    expect(unpaid.projected_balance).toBe("-1259.56");
    expect(unpaid.projected_tier).toBe("red");

    const { body: entry } = await user.post(`${pay}?month=${month}`, { date: `${month}-05` });
    const paid = await view(user, month);
    const [paidRow] = billsOf(paid);
    expect(paidRow?.paid).toBe(true);
    expect(paidRow?.overdue).toBe(false);
    expect(paidRow?.transaction_id).toBe(entry.id);
    expect(lastDay(paid).balance).toBe("-1259.56");
    expect(paid.projected_balance).toBe("-1259.56");
    expect(field(paid, "totals").spent).toBe("2259.56");

    await user.delete(`${pay}?month=${month}`);
    expect(await view(user, month)).toEqual(unpaid);
  });

  it("rules_6_8_and_9_due_dates_clamp_and_past_months_read_skipped", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-09-01");
    await addBill(user, "Cartão", "300", 31, "Cartão");
    await addBill(user, "Luz", "100", 1, "Luz");
    await owingSince("2026-09-01");
    let commonYear = yearOf(today()) + 1;
    while (isCalendarDate(`${commonYear}-02-29`)) commonYear += 1;

    const october = await view(user, "2026-10");
    const february = await view(user, `${commonYear}-02`);
    const current = await view(user, monthText(today()));

    const rows = (month: Row) => billsOf(month).map((bill) => [bill.due_date, bill.skipped === true]);
    expect(rows(october)).toEqual([
      ["2026-10-01", true],
      ["2026-10-31", true],
    ]);
    expect(october.projected_balance).toBe("1000.00");
    expect(rows(february)[1]).toEqual([`${commonYear}-02-28`, false]);
    const firstDue = String(billsOf(current)[0]?.due_date);
    expect(rows(current)[0]?.[1]).toBe(today() > firstDue);
  });

  it("d35_a_stopped_bill_keeps_its_paid_month_and_leaves_the_next", async () => {
    const user = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(user, "1000", "2026-11-01");
    await openAt(bia, "0", "2026-11-01");
    const stopped = await addBill(user, "Internet", "100", 10, "Internet");
    const archived = await addBill(user, "Luz", "50", 10, "Luz");
    await addBill(bia, "Internet", "999", 10, "Internet");
    await owingSince("2026-11-01");
    for (const bill of [stopped, archived]) {
      await user.post(`/api/bills/${String(bill.id)}/pay`, { date: "2026-11-10" });
    }
    await user.delete(`/api/bills/${String(archived.id)}`);
    await db().execute(
      sql`UPDATE recurring_bills SET last_month = '2026-11-01' WHERE id = ${String(stopped.id)}::uuid`,
    );

    const november = await view(user, "2026-11");
    const december = await view(user, "2026-12");
    const theirs = await view(bia, "2026-12");

    const listed = billsOf(november);
    expect(listed, JSON.stringify(november)).toHaveLength(1);
    expect([listed[0]?.name, listed[0]?.paid, listed[0]?.amount]).toEqual(["Internet", true, "100.00"]);
    expect(field(november, "totals").spent).toBe("150.00");
    expect(november.projected_balance).toBe("850.00");
    expect(december.bills_of_month).toEqual([]);
    expect(december.projected_balance).toBe("850.00");
    expect(billsOf(theirs)[0]?.amount).toBe("999.00");
  });

  it("d35_fies_lists_its_parcela_then_the_last_one_then_nothing", async () => {
    const user = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const thisMonth = firstOf(today());
    await openAt(user, "1000", thisMonth);
    await openAt(bia, "1000", thisMonth);
    const { status, body: fies } = await user.post("/api/bills", {
      name: "Fies",
      amount: "300",
      due_day: 31,
      category_id: await categoryId(user, "Internet"),
      installments: 6,
      last_month: addMonths(thisMonth, 1),
    });
    expect(status, JSON.stringify(fies)).toBe(201);
    expect([fies.installments, fies.active]).toEqual([6, true]);
    await addBill(bia, "Internet", "100", 31, "Internet");
    await owingSince(thisMonth);

    const now = await view(user, monthsAhead(0));
    const next = await view(user, monthsAhead(1));
    const after = await view(user, monthsAhead(2));
    const theirs = await view(bia, monthsAhead(2));
    const { body: forecast } = await user.get(FORECAST);

    const parcela = (month: Row) => [billsOf(month)[0]?.installment, billsOf(month)[0]?.installments];
    expect(parcela(now)).toEqual([5, 6]);
    expect(parcela(next)).toEqual([6, 6]);
    expect(after.bills_of_month).toEqual([]);
    expect(billsOf(theirs)[0]?.installment).toBeNull();
    expect(lastDay(forecast).projected_balance).toBe("400.00");
    expect(days(forecast).every((day) => day.projected_balance !== "100.00")).toBe(true);
  });

  it("sol51_the_forecast_walks_twelve_months_of_the_callers_bills", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = firstOf(today());
    await openAt(ana, "1000", first);
    await openAt(bia, "1000", first);
    await addBill(ana, "Aluguel", "1600", 31, "Aluguel");
    await addBill(bia, "Aluguel", "999", 1, "Aluguel");
    await owingSince(first);

    const { status, body: forecast } = await ana.get(FORECAST);

    expect(status, JSON.stringify(forecast)).toBe(200);
    expect(forecast.today).toBe(today());
    const ahead = days(forecast);
    expect(ahead[0]?.date).toBe(today());
    expect(lastDay(forecast).date).toBe(horizonEnd());
    const dip = ahead.find((day) => day.date === monthEnd(addMonths(first, 1))) ?? {};
    expect([dip.projected_balance, dip.projected_tier]).toEqual(["-2200.00", "red"]);
    for (const month of [monthsAhead(0), monthsAhead(1)]) {
      for (const day of days(await view(ana, month)).filter((each) => String(each.date) >= today())) {
        const same = ahead.find((each) => each.date === day.date) ?? {};
        expect([same.projected_balance, same.projected_tier], String(day.date)).toEqual([
          day.projected_balance,
          day.projected_tier,
        ]);
      }
    }

    expect(await anonymous("GET", FORECAST)).toBe(401);
  });

  it("forecast_an_unpaid_bill_dips_its_clamped_due_day_two_months_ahead", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", today());
    await addBill(user, "Aluguel", "1600", 31, "Aluguel");

    const month = await view(user, monthsAhead(2));

    const all = days(month);
    const before = all.at(-2) ?? {};
    const last = lastDay(month);
    expect([before.projected_balance, before.projected_tier]).toEqual(["-2200.00", "red"]);
    expect([last.projected_balance, last.projected_tier, last.balance]).toEqual(["-3800.00", "red", "1000.00"]);
    expect(billsOf(month)[0]?.lands_on).toBe(last.date);
    expect(month.projected_balance).toBe("-3800.00");
  });

  it("sol55_last_months_unpaid_bill_counts_nowhere_until_paid_in_its_own_month", async () => {
    const user = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const thisMonth = firstOf(today());
    const lastMonth = addMonths(thisMonth, -1);
    await openAt(user, "1000", lastMonth);
    await openAt(bia, "1000", lastMonth);
    const aluguel = await addBill(user, "Aluguel", "1800", 1, "Aluguel");
    await addBill(bia, "Aluguel", "999", 1, "Aluguel");
    await owingSince(lastMonth);
    const path = monthUri(monthText(thisMonth));

    const { status, body: month } = await user.get(path);

    expect(status, JSON.stringify(month)).toBe(200);
    const dueToday = today() === thisMonth;
    expect(billsOf(month).map((bill) => [bill.due_date, bill.skipped, bill.lands_on])).toEqual([
      [thisMonth, !dueToday, dueToday ? thisMonth : null],
    ]);
    expect(month.projected_balance).toBe(dueToday ? "-800.00" : "1000.00");
    const [lastRow] = billsOf(await view(user, monthText(lastMonth)));
    expect([lastRow?.bill_id, lastRow?.skipped, lastRow?.paid]).toEqual([aluguel.id, true, false]);

    const pay = `/api/bills/${String(aluguel.id)}/pay?month=${monthText(lastMonth)}`;
    const { status: paidStatus, body: entry } = await user.post(pay, { date: lastMonth });
    expect(paidStatus, JSON.stringify(entry)).toBe(201);
    const paid = (await user.get(path)).body;
    expect(billsOf(paid)).toHaveLength(1);
    expect(paid.balance_today).toBe("-800.00");
    expect(paid.projected_balance).toBe(dueToday ? "-2600.00" : "-800.00");
  });

  it("sol55_a_payment_before_a_moved_opening_still_pays_its_month", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-10-01");
    const luz = await addBill(user, "Luz", "100", 25, "Luz");
    await owingSince("2026-10-01");
    const { status, body: entry } = await user.post(`/api/bills/${String(luz.id)}/pay`, { date: "2026-10-10" });
    expect(status, JSON.stringify(entry)).toBe(201);
    await openAt(user, "1000", "2026-10-15");

    const october = await view(user, "2026-10");
    const current = await view(user, monthText(today()));

    expect(billsOf(october)[0]?.paid).toBe(true);
    expect(billsOf(october)[0]?.transaction_id).toBe(entry.id);
    expect(lastDay(october).balance).toBe("1000.00");
    expect(
      billsOf(current).every((bill) => bill.due_date !== "2026-10-25"),
      JSON.stringify(current),
    ).toBe(true);
  });

  it("sol164_the_callers_declared_estimate_counts_from_tomorrow_in_view_and_forecast", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = firstOf(today());
    await openAt(ana, "1000", first);
    await openAt(bia, "1000", first);
    await log(ana, today(), "daily", "10", "Mercado");
    const off = await view(ana, monthsAhead(1));
    expect(days(off).every((day) => day.previsto === "0.00" && day.projected_balance === "990.00")).toBe(true);

    const on = { daily_estimate: "50.00", daily_estimate_on: true };
    expect((await bia.patch("/api/settings", on)).status).toBe(200);
    expect(await view(ana, monthsAhead(1))).toEqual(off);

    expect((await ana.patch("/api/settings", on)).status).toBe(200);
    const next = await view(ana, monthsAhead(1));
    const thisDays = days(await view(ana, monthsAhead(0)));
    const todayRow = thisDays.find((day) => day.is_today === true) ?? {};
    expect([todayRow.previsto, todayRow.projected_balance]).toEqual(["0.00", "990.00"]);
    const left = thisDays.filter((day) => day.is_future === true).length;
    const dayOne = days(next)[0] ?? {};
    expect(dayOne.previsto).toBe("50.00");
    expect(dayOne.balance).toBe("990.00");
    expect(dayOne.projected_balance).toBe(`${990 - 50 * (left + 1)}.00`);
    expect(next.totals).toEqual(off.totals);
    expect(next.savings).toEqual(off.savings);
    expect(next.balance_today).toBe(off.balance_today);

    const { body: forecast } = await ana.get(FORECAST);
    const end = await view(ana, monthsAhead(11));
    expect(days(forecast)[0]?.projected_balance).toBe("990.00");
    expect(lastDay(forecast).projected_balance).toBe(lastDay(end).projected_balance);
    expect(end.projected_balance).toBe(lastDay(forecast).projected_balance);
    const { body: theirs } = await bia.get(FORECAST);
    expect(lastDay(theirs).projected_balance).toBe(
      new Money(String(lastDay(forecast).projected_balance)).plus(10).toFixed(2),
    );
  });
});

describe("GET /api/months/{month}: cards", () => {
  it("d28_card_spends_move_the_balance_on_the_faturas_due_date_only", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    await openAt(bia, "1000", `${monthsAhead(0)}-01`);
    const porto = await card(ana, "Porto");
    const nubank = await card(bia, "Nubank");
    await spend(ana, `${monthsAhead(1)}-02`, "50", porto);
    await spend(ana, `${monthsAhead(1)}-04`, "30", porto);
    await spend(bia, `${monthsAhead(1)}-02`, "70", nubank);
    await owingSince(`${monthsAhead(2)}-01`);

    const month = await view(ana, monthsAhead(1));
    const next = await view(ana, monthsAhead(2));
    const theirs = await view(bia, monthsAhead(1));

    expect(faturas(month)).toEqual([row("Porto", "50.00", due(1), false)]);
    expect(billsOf(month).map((bill) => bill.lands_on)).toEqual([due(1)]);
    expect(balances(month, 31).every((balance) => balance === "1000.00")).toBe(true);
    expect(field(month, "totals").spent).toBe("80.00");
    expect(month.projected_balance).toBe("950.00");
    expect(faturas(next)).toEqual([row("Porto", "30.00", due(2), false)]);
    expect(billsOf(next).map((bill) => bill.lands_on)).toEqual([due(2)]);
    expect(next.projected_balance).toBe("920.00");
    expect(faturas(theirs)).toEqual([row("Nubank", "70.00", due(1), false)]);
    expect(theirs.projected_balance).toBe("930.00");

    await payCard(ana, porto, monthsAhead(1), due(1), "52");
    const paid = await view(ana, monthsAhead(1));

    expect(faturas(paid)).toEqual([row("Porto", "52.00", due(1), true)]);
    expect(balances(paid, 10).slice(8)).toEqual(["1000.00", "948.00"]);
    expect(field(paid, "totals").spent).toBe("80.00");
    expect(paid.projected_balance).toBe("948.00");
  });

  it("d28_the_forecast_drops_a_card_spend_on_its_fatura_due_date", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", firstOf(today()));
    const porto = await card(ana, "Porto");
    await spend(ana, today(), "50", porto);

    const { status, body: forecast } = await ana.get(FORECAST);

    expect(status, JSON.stringify(forecast)).toBe(200);
    const ahead = days(forecast);
    expect(ahead[0]?.projected_balance).toBe("1000.00");
    expect(lastDay(forecast).projected_balance).toBe("950.00");
    const due = String(ahead.find((day) => day.projected_balance === "950.00")?.date);
    const month = await view(ana, due.slice(0, 7));
    expect(faturas(month)).toEqual([row("Porto", "50.00", due, false)]);
    for (const day of days(month)) {
      const same = ahead.find((each) => each.date === day.date);
      if (same !== undefined) expect(same.projected_balance, String(day.date)).toBe(day.projected_balance);
    }
  });

  it("d28_an_archived_card_keeps_its_unpaid_fatura_in_the_month", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const porto = await card(ana, "Porto");
    await spend(ana, `${monthsAhead(1)}-02`, "50", porto);

    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);
    const month = await view(ana, monthsAhead(1));

    expect(faturas(month)).toEqual([row("Porto", "50.00", due(1), false)]);
    expect(month.projected_balance).toBe("950.00");
  });

  it("d28_spends_before_a_moved_opening_still_fill_the_fatura_due_after_it", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const porto = await card(ana, "Porto");
    await spend(ana, `${monthsAhead(0)}-28`, "50", porto);
    await spend(ana, `${monthsAhead(1)}-02`, "30", porto);
    await openAt(ana, "1000", `${monthsAhead(1)}-01`);

    const month = await view(ana, monthsAhead(1));

    expect(faturas(month)).toEqual([row("Porto", "80.00", due(1), false)]);
    expect(balances(month, 28).every((balance) => balance === "1000.00")).toBe(true);
    expect(month.projected_balance).toBe("920.00");
  });

  it("d30a_an_underpaid_fatura_carries_its_rest_into_the_next_one", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const porto = await card(ana, "Porto");
    await spend(ana, `${monthsAhead(0)}-05`, "50", porto);
    await spend(ana, `${monthsAhead(1)}-05`, "40", porto);
    await payCard(ana, porto, monthsAhead(1), due(1), "30");

    const unpaid = await view(ana, monthsAhead(2));
    expect(faturas(unpaid)).toEqual([row("Porto", "60.00", due(2), false)]);
    expect(unpaid.projected_balance).toBe("910.00");

    await payCard(ana, porto, monthsAhead(2), due(2), "60");
    const underpaid = await view(ana, monthsAhead(1));
    const settled = await view(ana, monthsAhead(2));
    const { body: firstReport } = await ana.get(`/api/reports/categories?month=${monthsAhead(0)}`);
    const { body: secondReport } = await ana.get(`/api/reports/categories?month=${monthsAhead(1)}`);

    expect(faturas(underpaid)).toEqual([row("Porto", "30.00", due(1), true)]);
    expect(faturas(settled)).toEqual([row("Porto", "60.00", due(2), true)]);
    expect(lastDay(settled).balance).toBe("910.00");
    expect(settled.projected_balance).toBe("910.00");
    expect([(firstReport.spending as Row[])[0]?.name, firstReport.spent_total]).toEqual(["Mercado", "50.00"]);
    expect([(secondReport.spending as Row[])[0]?.name, secondReport.spent_total]).toEqual(["Mercado", "40.00"]);
  });

  it("d28_a_december_spend_after_closing_is_januarys_fatura", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const [year, next] = [comingYear(), comingYear() + 1];
    const porto = await card(ana, "Porto");
    await spend(ana, `${year}-12-02`, "20", porto);
    await spend(ana, `${year}-12-05`, "40", porto);

    const december = await view(ana, `${year}-12`);
    const january = await view(ana, `${next}-01`);

    expect(faturas(december)).toEqual([row("Porto", "20.00", `${year}-12-10`, false)]);
    expect(faturas(january)).toEqual([row("Porto", "40.00", `${next}-01-10`, false)]);
    expect(january.projected_balance).toBe("940.00");
  });

  it("d28_a_card_parcela_lands_one_fatura_each_month", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const [year, next] = [comingYear(), comingYear() + 1];
    const porto = await card(ana, "Porto");
    await created(ana, {
      date: `${year}-11-05`,
      amount: "90",
      kind: "daily",
      installments: 3,
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
    });

    const november = await view(ana, `${year}-11`);
    const december = await view(ana, `${year}-12`);
    const january = await view(ana, `${next}-01`);
    const february = await view(ana, `${next}-02`);

    expect(faturas(november)).toEqual([]);
    expect(faturas(december)).toEqual([row("Porto", "30.00", `${year}-12-10`, false)]);
    expect(faturas(january)).toEqual([row("Porto", "30.00", `${next}-01-10`, false)]);
    expect(faturas(february)).toEqual([row("Porto", "30.00", `${next}-02-10`, false)]);
    expect(february.projected_balance).toBe("910.00");
  });

  it("d28_a_fatura_paid_before_its_due_date_leaves_the_balance_once", async () => {
    vi.stubEnv("SOLDI_TEST_CLOCK", "1");
    vi.stubEnv("SOLDI_TODAY", "2026-11-05");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const porto = await card(ana, "Porto");
    await spend(ana, "2026-11-02", "50", porto);
    await payCard(ana, porto, "2026-11", "2026-11-05", "50");

    const november = await view(ana, "2026-11");
    const december = await view(ana, "2026-12");

    expect(faturas(november)).toEqual([row("Porto", "50.00", "2026-11-10", true)]);
    expect(balances(november, 5).slice(3)).toEqual(["1000.00", "950.00"]);
    expect(november.projected_balance).toBe("950.00");
    expect(faturas(december)).toEqual([]);
    expect(december.projected_balance).toBe("950.00");
  });

  it("d32_a_weekly_series_on_a_card_lands_each_member_in_its_own_fatura", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", `${monthsAhead(0)}-01`);
    const porto = await card(ana, "Porto");
    await created(ana, {
      date: `${monthsAhead(1)}-02`,
      amount: "50",
      kind: "daily",
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
      repeat_months: 4,
      repeat_every: "week",
    });
    await owingSince(`${monthsAhead(2)}-01`);

    expect(faturas(await view(ana, monthsAhead(1)))).toEqual([row("Porto", "50.00", due(1), false)]);
    expect(faturas(await view(ana, monthsAhead(2)))).toEqual([row("Porto", "150.00", due(2), false)]);
  });
});

describe("PUT /api/months/{month}/note", () => {
  it("p6_a_month_note_is_stored_replaced_and_deleted_by_a_blank", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-01-01");

    expect((await user.put("/api/months/2026-06/note", { note: "  1ª parcela do 13º  " })).status).toBe(204);
    expect(await notes(user)).toEqual([["2026-06", "1ª parcela do 13º"]]);

    expect((await user.put("/api/months/2026-06/note", { note: "é".repeat(140) })).status).toBe(204);
    expect(await notes(user)).toEqual([["2026-06", "é".repeat(140)]]);

    expect((await user.put("/api/months/2026-06/note", { note: "   " })).status).toBe(204);
    expect(await notes(user)).toEqual([]);
    expect((await user.put("/api/months/2026-06/note", { note: "" })).status).toBe(204);
  });

  it("p6_the_savings_year_shows_notes_from_the_opening_month_through_december", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-03-15");

    for (const [month, note] of [
      ["2026-02", "antes da abertura"],
      ["2026-03", "abertura"],
      ["2026-12", "previsto"],
    ] as const) {
      expect((await user.put(`/api/months/${month}/note`, { note })).status, month).toBe(204);
    }

    expect(await notes(user)).toEqual([
      ["2026-12", "previsto"],
      ["2026-03", "abertura"],
    ]);
  });

  it("p6_a_bad_month_or_a_long_note_is_422", async () => {
    const user = await anotherUser("ana@example.com");

    for (const [uri, body, expected] of [
      ["/api/months/2026-13/note", { note: "x" }, "month"],
      ["/api/months/1999-12/note", { note: "x" }, "month"],
      ["/api/months/2026-06/note", { note: "a".repeat(141) }, "note"],
      ["/api/months/2026-06/note", { note: "a\u0000b" }, "note"],
    ] as const) {
      const { status, body: problem } = await user.put(uri, body);
      expect(status, `${uri} ${JSON.stringify(problem)}`).toBe(422);
      expect(firstField(problem), uri).toBe(expected);
    }
    expect((await user.put("/api/months/2026-06/note", { note: "x", color: "red" })).status).toBe(422);
  });

  it("p6_notes_are_per_user", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2026-01-01");
    await openAt(bia, "0", "2026-01-01");

    await ana.put("/api/months/2026-06/note", { note: "da Ana" });
    await bia.put("/api/months/2026-06/note", { note: "da Bia" });
    await bia.put("/api/months/2026-07/note", { note: "só Bia" });
    await bia.put("/api/months/2026-06/note", { note: " " });

    expect(await notes(ana)).toEqual([["2026-06", "da Ana"]]);
    expect(await notes(bia)).toEqual([["2026-07", "só Bia"]]);
  });

  it("p6_a_month_note_needs_a_session", async () => {
    expect(await anonymous("PUT", "/api/months/2026-06/note", { note: "x" })).toBe(401);
  });
});

describe("months: open series (D36)", () => {
  it("d36_a_fixo_salario_counts_in_every_month_ahead_without_typing", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = `${monthsAhead(0)}-01`;
    for (const user of [ana, bia]) {
      await openAt(user, "0", first);
      await fixoSalario(user);
    }
    // A series written long ago: its members stop a month after today.
    await db().execute(sql`
      DELETE FROM transactions t USING users u
      WHERE u.id = t.user_id AND u.email = 'ana@example.com'
        AND t.date > ${today()}::date + interval '1 month'`);
    expect((await rowsAndMonths("ana@example.com"))[0]).toBeLessThanOrEqual(2);

    const { status, body: forecast } = await ana.get(FORECAST);

    expect(status, JSON.stringify(forecast)).toBe(200);
    expect(await rowsAndMonths("ana@example.com")).toEqual([12, 12]);
    expect(lastDay(forecast).projected_balance).toBe("12000.00");
    expect(await rowsAndMonths("bia@example.com")).toEqual([12, 12]);

    const month = await view(ana, monthsAhead(24));
    expect(field(month, "totals").income).toBe("1000.00");
    expect(await rowsAndMonths("ana@example.com")).toEqual([25, 25]);

    expect(await ana.list(`/api/transactions?month=${monthsAhead(30)}`)).toHaveLength(1);
    expect(await rowsAndMonths("ana@example.com")).toEqual([31, 31]);

    const far = await view(ana, monthsAhead(80));
    expect(field(far, "totals").income).toBe("0.00");
    expect(await rowsAndMonths("ana@example.com")).toEqual([60, 60]);
    expect(await rowsAndMonths("bia@example.com")).toEqual([12, 12]);
  });

  it("d36_a_read_with_nothing_behind_takes_no_series_lock", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", `${monthsAhead(0)}-01`);
    const salary = await fixoSalario(ana);
    const lock = await db().$client.connect();
    await lock.query("BEGIN");
    await lock.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
      String((salary.series as Row).id),
    ]);

    try {
      const statuses = [
        (await ana.get(FORECAST)).status,
        (await ana.get(monthUri(monthsAhead(11)))).status,
        (await ana.get(`/api/transactions?month=${monthsAhead(5)}`)).status,
      ];
      expect(statuses).toEqual([200, 200, 200]);
    } finally {
      await lock.query("COMMIT");
      lock.release();
    }
    expect(await rowsAndMonths("ana@example.com")).toEqual([12, 12]);
  });

  it("d36_a_card_subscription_lands_in_the_fatura_of_each_month", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    await subscription(ana, porto);
    await spend(bia, today(), "70", nubank);

    for (const ahead of [2, 6, 20]) {
      expect(faturas(await view(ana, monthsAhead(ahead))), String(ahead)).toEqual([
        row("Porto", "30.00", due(ahead), false),
      ]);
    }
    expect(await rowsAndMonths("bia@example.com")).toEqual([1, 1]);
  });

  it("sol295_parar_a_card_subscription_removes_a_full_payment_it_empties", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    const subscribed = await subscription(ana, porto);
    await subscription(bia, nubank);
    await payFatura(ana, porto, 2);
    const [fifth] = await ana.list(`/api/transactions?month=${monthsAhead(4)}`);
    const stopAt = async (entry: Row) => {
      const { status, body } = await ana.patch(`/api/transactions/${String(entry.id)}`, { open_ended: false });
      expect(status, JSON.stringify(body)).toBe(200);
    };

    await stopAt(fifth ?? {});

    expect(faturas(await view(ana, monthsAhead(2)))).toEqual([row("Porto", "30.00", due(2), true)]);
    expect(await ana.list(`/api/transactions?month=${monthsAhead(8)}`)).toEqual([]);
    expect(await rowsAndMonths("bia@example.com")).toEqual([12, 12]);

    expect((await ana.delete(`/api/transactions/${String(subscribed.id)}?scope=following`)).status).toBe(204);

    expect(await rowsAndMonths("ana@example.com")).toEqual([0, 0]);
  });

  it("sol295_a_card_subscription_grows_past_a_part_paid_fatura", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    await subscription(ana, porto);
    await subscription(bia, nubank);
    await payFatura(ana, porto, 15);

    await view(ana, monthsAhead(18));

    expect(await cardSpends(ana, 13)).toBe(1);
    expect(await cardSpends(ana, 15)).toBe(1);
    expect(faturas(await view(ana, monthsAhead(15)))).toEqual([row("Porto", "30.00", due(15), true)]);
    expect(await cardSpends(bia, 15)).toBe(1);
  });

  it("sol295_tornar_sem_fim_on_a_card_grows_into_a_fatura_paid_ahead", async () => {
    const [ana, , porto] = await twoCards();
    const entry = await created(ana, {
      date: today(),
      amount: "30",
      kind: "daily",
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
    });
    await payFatura(ana, porto, 5);

    const { status, body } = await ana.patch(`/api/transactions/${String(entry.id)}`, { open_ended: true });

    expect(status, JSON.stringify(body)).toBe(200);
    expect(await cardSpends(ana, 5)).toBe(1);
  });
});

describe("GET /api/months/{month}/faturas/{card_id}", () => {
  it("sol119_a_fatura_lists_its_spends_and_the_next_six_months", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    // Closing 3, due 10: day 5 of month 1 and day 2 of month 2 both join the fatura due in month 2.
    await spend(ana, `${monthsAhead(1)}-05`, "80", porto);
    await spend(ana, `${monthsAhead(2)}-02`, "30", porto);
    await created(ana, {
      date: `${monthsAhead(1)}-05`,
      amount: "300",
      kind: "daily",
      installments: 3,
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
    });
    await spend(bia, `${monthsAhead(1)}-05`, "70", nubank);

    const { status, body: fatura } = await ana.get(faturaUri(porto, 2));

    expect(status, JSON.stringify(fatura)).toBe(200);
    expect([fatura.month, fatura.total, fatura.carried, fatura.paid]).toEqual([
      monthsAhead(2),
      "210.00",
      "0.00",
      "0.00",
    ]);
    const entries = fatura.entries as Row[];
    expect(entries).toHaveLength(3);
    expect(entries.every((entry) => entry.card_id === porto)).toBe(true);
    expect(totals(fatura)).toEqual(["100.00", "100.00", "0.00", "0.00", "0.00", "0.00"]);
    expect((fatura.ahead as Row[])[0]?.month).toBe(monthsAhead(3));
    expect((await bia.get(faturaUri(nubank, 2))).body.total).toBe("70.00");
    expect(await rowsAndMonths("bia@example.com")).toEqual([1, 1]);
  });

  it("sol119_a_partial_payment_carries_into_the_next_panel", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    await spend(ana, `${monthsAhead(1)}-05`, "50", porto);
    await spend(ana, `${monthsAhead(3)}-05`, "30", porto);
    await spend(bia, `${monthsAhead(1)}-05`, "50", nubank);
    await payFatura(ana, porto, 2); // pays 30 of 50
    await payFatura(ana, porto, 4); // pays 30 of 30

    const paid = (await ana.get(faturaUri(porto, 2))).body;
    const next = (await ana.get(faturaUri(porto, 3))).body;
    const settled = (await ana.get(faturaUri(porto, 4))).body;
    const after = (await ana.get(faturaUri(porto, 5))).body;

    expect([paid.total, paid.paid]).toEqual(["50.00", "30.00"]);
    expect([next.total, next.carried, (next.entries as Row[]).length]).toEqual(["20.00", "20.00", 0]);
    const month = await view(ana, monthsAhead(3));
    expect(billsOf(month).find((bill) => bill.bill_id === porto)?.amount).toBe(next.total);
    expect([settled.total, settled.carried, settled.paid]).toEqual(["30.00", "0.00", "30.00"]);
    expect([after.total, after.carried]).toEqual(["0.00", "0.00"]);
    const theirs = (await bia.get(faturaUri(nubank, 2))).body;
    expect([theirs.total, theirs.paid]).toEqual(["50.00", "0.00"]);
  });

  it("sol119_a_subscription_is_committed_in_every_month_ahead_even_far_off", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    await subscription(ana, porto);
    await subscription(bia, nubank);

    const near = (await ana.get(faturaUri(porto, 1))).body;
    const far = (await ana.get(faturaUri(porto, 20))).body;

    expect(near.total).toBe("30.00");
    const [firstEntry] = near.entries as Row[];
    expect((firstEntry?.series as Row | undefined)?.open_ended).toBe(true);
    expect(totals(near)).toEqual(Array(6).fill("30.00"));
    expect(totals(far)).toEqual(Array(6).fill("30.00"));
    expect(await rowsAndMonths("bia@example.com")).toEqual([12, 12]);
  });

  it("sol305_a_deleted_card_ends_its_subscriptions_after_today_and_keeps_what_was_bought", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    const netflix = await subscription(ana, porto);
    await subscription(bia, nubank);
    await created(ana, {
      date: today(),
      amount: "150",
      kind: "daily",
      category_id: await categoryId(ana, "Mercado"),
      card_id: porto,
      installments: 3,
    });
    await ana.get(faturaUri(porto, 12));
    const subscriptions = async (months: number) =>
      (await ana.list(`/api/transactions?month=${monthsAhead(months)}`)).filter(({ amount }) => amount === "30.00");
    expect(await subscriptions(5)).toHaveLength(1);

    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);

    expect(await Promise.all([0, 1, 2, 5, 11].map(async (months) => (await subscriptions(months)).length))).toEqual([
      1, 0, 0, 0, 0,
    ]);
    const [kept] = await subscriptions(0);
    expect([kept?.id, (kept?.series as Row | null)?.open_ended ?? false]).toEqual([netflix.id, false]);
    expect(await cardSpends(ana, 2)).toBe(1);
    expect(totals((await bia.get(faturaUri(nubank, 6))).body)).toEqual(Array(6).fill("30.00"));
  });

  it("sol305_a_subscription_moved_to_another_card_goes_on_when_the_old_card_is_deleted", async () => {
    const [ana, , porto] = await twoCards();
    const inter = await card(ana, "Inter");
    await subscription(ana, porto);
    await ana.get(faturaUri(porto, 3));
    const [next] = (await ana.list(`/api/transactions?month=${monthsAhead(1)}`)).filter(
      ({ card_id }) => card_id === porto,
    );
    const moved = await ana.patch(`/api/transactions/${String(next?.id)}?scope=following`, { card_id: inter });
    expect(moved.status).toBe(200);

    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);

    expect(totals((await ana.get(faturaUri(inter, 12))).body)).toEqual(Array(6).fill("30.00"));
  });

  it.each(["the balance", "another card"])(
    "sol305_a_subscription_moved_from_%s_to_a_deleted_card_does_not_grow_back",
    async (before) => {
      const [ana, , porto] = await twoCards();
      const inter = await card(ana, "Inter");
      await created(ana, {
        date: today(),
        amount: "30",
        kind: "daily",
        category_id: await categoryId(ana, "Mercado"),
        open_ended: true,
        ...(before === "another card" && { card_id: inter }),
      });
      await ana.get(faturaUri(porto, 3));
      const [next] = await ana.list(`/api/transactions?month=${monthsAhead(1)}`);
      const moved = await ana.patch(`/api/transactions/${String(next?.id)}?scope=following`, { card_id: porto });
      expect(moved.status).toBe(200);

      expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);
      await ana.get(faturaUri(inter, 12));

      const entries = await Promise.all(
        [0, 1, 2, 11].map(async (months) => (await ana.list(`/api/transactions?month=${monthsAhead(months)}`)).length),
      );
      expect(entries).toEqual([1, 0, 0, 0]);
    },
  );

  it("sol119_only_the_callers_card_answers_and_bad_input_is_refused", async () => {
    const [ana, bia, porto, nubank] = await twoCards();
    const rent = await addBill(ana, "Aluguel", "1000", 10, "Aluguel");
    await spend(ana, `${monthsAhead(1)}-05`, "50", porto);
    await spend(bia, `${monthsAhead(1)}-05`, "70", nubank);

    expect((await bia.get(faturaUri(porto, 2))).status).toBe(404);
    expect((await ana.get(faturaUri(String(rent.id), 2))).status).toBe(404);
    expect((await ana.get(faturaUri(randomUUID(), 2))).status).toBe(404);
    expect((await ana.get(faturaUri("not-a-uuid", 2))).status).toBe(400);
    expect((await ana.get(`/api/months/2026-13/faturas/${porto}`)).status).toBe(422);
    expect((await ana.get(`/api/months/2101-01/faturas/${porto}`)).status).toBe(422);
    const { status, body: problem } = await ana.get(`/api/months/2000-01/faturas/${porto}`);
    expect([status, problem.type]).toEqual([422, "urn:soldi:error:month-before-opening"]);
    expect(await anonymous("GET", faturaUri(porto, 2))).toBe(401);

    expect((await ana.delete(`/api/bills/${porto}`)).status).toBe(204);
    const { status: archivedStatus, body: archived } = await ana.get(faturaUri(porto, 2));
    expect([archivedStatus, archived.total]).toEqual([200, "50.00"]);
    expect((await bia.get(faturaUri(nubank, 2))).body.total).toBe("70.00");
  });
});

describe("GET /api/months?from&to: the planilha in one read (SOL-253)", () => {
  const rangeUri = (from: string, to: string): string => `/api/months?from=${from}&to=${to}`;

  it("sol253_a_range_answers_each_months_view_and_entries_as_their_own_reads", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = addMonths(firstOf(today()), -1);
    const months = [0, 1, 2, 3].map((offset) => monthText(addMonths(first, offset)));
    await openAt(ana, "1000", first);
    await openAt(bia, "5", first);
    await fixoSalario(ana);
    await addBill(ana, "Aluguel", "700", 10, "Aluguel");
    const porto = await card(ana, "Porto");
    await spend(ana, `${months[2]}-04`, "50", porto);
    await log(ana, `${months[0]}-03`, "daily", "12.34", "Mercado");
    await log(bia, `${months[1]}-02`, "income", "99", "Salário");
    await openAt(ana, "1000", `${months[0]}-02`);

    const { status, body } = await ana.get(rangeUri(months[0] ?? "", months[3] ?? ""));

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.months).toEqual(await Promise.all(months.map((month) => view(ana, month))));
    const lists = await Promise.all(months.toReversed().map((month) => ana.list(`/api/transactions?month=${month}`)));
    expect(body.transactions).toEqual(lists.flat());
    expect((body.transactions as Row[]).length).toBeGreaterThan(4);
  });

  it("sol253_one_month_is_a_range_too", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "10", "2026-11-01");

    const { status, body } = await user.get(rangeUri("2026-11", "2026-11"));

    expect(status).toBe(200);
    expect(body.months).toEqual([await view(user, "2026-11")]);
    expect(body.transactions).toEqual([]);
  });

  it("sol253_a_bad_reversed_or_long_range_is_422_a_missing_end_400_and_no_session_401", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-01");

    for (const [query, wrong] of [
      ["from=2026-13&to=2027-01", "from"],
      ["from=2026-11&to=nov", "to"],
      ["from=2027-01&to=2026-12", "to"],
      ["from=2026-11&to=2028-11", "to"],
    ] as const) {
      const { status, body: problem } = await user.get(`/api/months?${query}`);
      expect(status, query).toBe(422);
      expect(firstField(problem), query).toBe(wrong);
    }
    expect((await user.get("/api/months?to=2026-12")).status).toBe(400);
    const before = await user.get(rangeUri("2026-10", "2026-12"));
    expect([before.status, slug(before.body)]).toEqual([422, "month-before-opening"]);
    expect((await user.get(rangeUri("2026-11", "2028-10"))).status).toBe(200);
    expect(await anonymous("GET", rangeUri("2026-11", "2026-12"))).toBe(401);
  });
});
