import { describe, expect, it } from "vitest";

import { addMonths, firstOf, horizonEnd, latest } from "../../../../shared/calendar/calendar.ts";
import { type BillMonth, billMonths, faturas, type Payment } from "../../../../shared/db/faturas.ts";
import { AppError } from "../../../../shared/http/problem.ts";
import { Money, type Spending } from "../../../../shared/money/money.ts";
import type { CategoryKind } from "../../../categories/schemas.ts";
import type { Settings } from "../../../settings/schemas.ts";
import type { Transaction } from "../../../transactions/schemas.ts";
import {
  autoPaid,
  cardFatura,
  checkOpening,
  type DaySum,
  forecast,
  type MonthBill,
  monthView,
  nextDue,
  tier,
} from "../../domain.ts";
import type { Forecast, MonthView } from "../../schemas.ts";

/** `Uuid::from_u128`. */
const uuid = (value: number): string => `00000000-0000-0000-0000-${String(value).padStart(12, "0")}`;

const settings = (openingBalance: string, openingDate: string): Settings => ({
  opening_balance: openingBalance,
  opening_date: openingDate,
  tier_red: "-500",
  tier_zero: "0",
  tier_yellow: "1000",
  tier_green: "2000",
  currency: "BRL",
  savings_target_pct: null,
  daily_estimate: null,
  daily_estimate_on: false,
});

const estimate = (base: Settings, amount: string): Settings => ({
  ...base,
  daily_estimate: amount,
  daily_estimate_on: true,
});

const sum = (date: string, kind: CategoryKind, amount: string): DaySum => ({
  date,
  kind,
  withdrawn: false,
  card_id: null,
  amount,
});

const resgate = (date: string, amount: string): DaySum => ({ ...sum(date, "income", amount), withdrawn: true });

const spending = (income: string, spent: string, saved: string): Spending => ({
  income: new Money(income),
  spent: new Money(spent),
  saved: new Money(saved),
});

const NO_SPENDING = spending("0", "0", "0");

const withMonths = (
  month: string,
  opening: Settings,
  sums: DaySum[],
  bills: MonthBill[],
  overrides: BillMonth[],
  payments: Payment[],
  today: string,
): MonthView =>
  monthView({
    month: `${month}-01`,
    settings: opening,
    sums,
    bills,
    billMonths: overrides,
    payments,
    spending: NO_SPENDING,
    today,
  });

const withBills = (
  month: string,
  opening: Settings,
  sums: DaySum[],
  bills: MonthBill[],
  payments: Payment[],
  today: string,
): MonthView => withMonths(month, opening, sums, bills, [], payments, today);

const view = (month: string, opening: Settings, sums: DaySum[], today: string): MonthView =>
  withBills(month, opening, sums, [], [], today);

const adjusted = (bill: number, month: string, amount: string): BillMonth => ({
  bill_id: uuid(bill),
  month,
  amount,
  skipped: false,
});

const skipped = (bill: number, month: string): BillMonth => ({
  bill_id: uuid(bill),
  month,
  amount: null,
  skipped: true,
});

const bill = (id: number, name: string, amount: string, dueDay: number): MonthBill => ({
  id: uuid(id),
  name,
  icon: "home",
  color: "cat-6",
  amount,
  due_day: dueDay,
  closing_day: null,
  active_since: "2026-01-01",
  last_month: null,
  installments: null,
  variable: false,
});

const card = (id: number, name: string, closingDay: number, dueDay: number): MonthBill => ({
  ...bill(id, name, "0", dueDay),
  amount: null,
  closing_day: closingDay,
});

const since = (id: number, name: string, dueDay: number, on: string): MonthBill => ({
  ...bill(id, name, "100", dueDay),
  active_since: on,
});

const spend = (date: string, cardId: number, amount: string): DaySum => ({
  ...sum(date, "daily", amount),
  card_id: uuid(cardId),
});

const purchase = (date: string, cardId: number, amount: string): Transaction => ({
  id: uuid(100),
  date,
  amount,
  kind: "daily",
  category: {
    id: uuid(50),
    name: "Mercado",
    kind: "daily",
    color: "cat-1",
    icon: "shopping-cart",
    parent_id: null,
    is_savings: false,
    is_card_group: false,
    target: null,
    deadline: null,
  },
  note: null,
  recurring_bill_id: null,
  cofrinho_id: null,
  series: null,
  card_id: uuid(cardId),
  bill_month: null,
});

const payment = (
  billId: number,
  transaction: number,
  amount: string,
  date: string,
  month = firstOf(date),
): Payment => ({
  bill_id: uuid(billId),
  transaction_id: uuid(transaction),
  amount,
  date,
  month,
});

const faturaRows = (month: MonthView) =>
  month.bills_of_month.map((row) => [row.name, row.amount, row.due_date, row.is_card, row.paid, row.overdue]);

const rows = (month: MonthView) => month.bills_of_month.map((row) => [row.due_date, row.overdue, row.lands_on]);

const balances = (month: MonthView): string[] => month.days.map((day) => day.balance);

const dayOf = (month: MonthView, on: string) => {
  const found = month.days.find((day) => day.date === on);
  if (found === undefined) throw new Error(`no day ${on}`);
  return found;
};

const projected = (month: MonthView, on: string): [string, string] => {
  const found = dayOf(month, on);
  return [found.projected_balance, found.projected_tier];
};

const day = (month: MonthView, index: number) => {
  const found = month.days[index];
  if (found === undefined) throw new Error(`no day ${index}`);
  return found;
};

const firstRow = (month: MonthView) => {
  const found = month.bills_of_month[0];
  if (found === undefined) throw new Error("no bill row");
  return found;
};

const slug = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.problem.type.replace("urn:soldi:error:", "");
    throw error;
  }
  return "none";
};

const ahead = (opening: Settings, sums: DaySum[], bills: MonthBill[], today: string): Forecast =>
  forecast({ settings: opening, sums, bills, billMonths: [], payments: [], today });

const at = (year: Forecast, on: string): [string, string] => {
  const found = year.days.find((each) => each.date === on);
  if (found === undefined) throw new Error(`no forecast day ${on}`);
  return [found.projected_balance, found.projected_tier];
};

const ownersSums = (): DaySum[] => [
  sum("2026-11-23", "bill", "1925"),
  sum("2026-11-25", "daily", "241"),
  sum("2026-11-30", "income", "4575"),
];

const ownersBills = (): MonthBill[] => [
  bill(1, "Cartão", "4900", 23),
  bill(2, "Financiamento", "2000", 28),
  bill(3, "Condomínio", "1168", 30),
];

describe("months domain: cards", () => {
  it("d28_card_spends_leave_the_balance_until_their_fatura_is_due", () => {
    const spends = () => [spend("2026-11-02", 1, "50"), spend("2026-11-04", 1, "30")];
    const porto = () => [card(1, "Porto", 3, 10)];
    const opening = () => settings("1000", "2026-11-01");
    const november = withBills("2026-11", opening(), spends(), porto(), [], "2026-11-05");
    const december = withBills("2026-12", opening(), spends(), porto(), [], "2026-11-05");
    const year = ahead(opening(), spends(), porto(), "2026-11-05");

    expect(november.days.slice(0, 5).every((each) => each.balance === "1000.00" && each.daily === "0.00")).toBe(true);
    expect(faturaRows(november)).toEqual([["Porto", "50.00", "2026-11-10", true, false, false]]);
    expect(firstRow(november).lands_on).toBe("2026-11-10");
    expect(day(november, 8).projected_balance).toBe("1000.00");
    expect(day(november, 9).projected_balance).toBe("950.00");
    expect(november.projected_balance).toBe("950.00");
    expect(faturaRows(december)).toEqual([["Porto", "30.00", "2026-12-10", true, false, false]]);
    expect(day(december, 0).projected_balance).toBe("950.00");
    expect(december.projected_balance).toBe("920.00");
    expect(at(year, "2026-11-09")[0]).toBe("1000.00");
    expect(at(year, "2026-11-10")[0]).toBe("950.00");
    expect(at(year, "2026-12-10")[0]).toBe("920.00");
    expect(at(year, "2027-10-31")[0]).toBe("920.00");
  });

  it("d28_a_paid_fatura_shows_its_paid_amount_and_a_card_month_without_spends_is_not_listed", () => {
    const sums = () => [spend("2026-11-02", 1, "50"), sum("2026-11-10", "bill", "52")];
    const opening = () => settings("1000", "2026-10-01");
    const paid = () => [payment(1, 9, "52", "2026-11-10")];
    const porto = () => [card(1, "Porto", 3, 10)];
    const november = withBills("2026-11", opening(), sums(), porto(), paid(), "2026-11-20");
    const october = withBills("2026-10", opening(), sums(), porto(), paid(), "2026-11-20");

    expect(faturaRows(november)).toEqual([["Porto", "52.00", "2026-11-10", true, true, false]]);
    expect(firstRow(november).lands_on).toBeNull();
    expect(day(november, 8).balance).toBe("1000.00");
    expect(day(november, 9).balance).toBe("948.00");
    expect(november.projected_balance).toBe("948.00");
    expect(october.bills_of_month).toEqual([]);
    expect(october.projected_balance).toBe("1000.00");
  });

  it("d28_an_unpaid_fatura_of_last_month_enters_this_one_and_ignores_active_since", () => {
    const late: MonthBill = { ...card(1, "Porto", 3, 10), active_since: "2026-11-20" };
    const month = withBills(
      "2026-11",
      settings("1000", "2026-09-01"),
      [spend("2026-09-15", 1, "40"), spend("2026-10-20", 1, "60")],
      [late],
      [],
      "2026-11-05",
    );

    expect(faturaRows(month)).toEqual([["Porto", "100.00", "2026-11-10", true, false, false]]);
    expect(firstRow(month).lands_on).toBe("2026-11-10");
    expect(month.days.every((each) => each.balance === "1000.00")).toBe(true);
    expect(day(month, 8).projected_balance).toBe("1000.00");
    expect(day(month, 9).projected_balance).toBe("900.00");
    expect(month.projected_balance).toBe("900.00");
  });

  it("a_stored_opening_date_before_2000_owes_this_month_only", () => {
    const rent = since(1, "Aluguel", 5, "0001-01-01");

    const month = withBills("2000-02", settings("0", "0001-01-01"), [], [rent], [], "2000-02-04");

    expect(month.bills_of_month.map((row) => row.due_date)).toEqual(["2000-02-05"]);
    expect(month.projected_balance).toBe("-100.00");
  });

  it("d30a_an_underpaid_fatura_carries_its_rest_into_the_next_one_and_an_overpaid_carries_nothing", () => {
    const spends = () => [spend("2026-10-05", 1, "50"), spend("2026-11-05", 1, "40")];
    const paying = (amount: string): [DaySum[], Payment[]] => [
      [...spends(), sum("2026-11-10", "bill", amount)],
      [payment(1, 9, amount, "2026-11-10")],
    ];
    const opening = () => settings("1000", "2026-10-01");
    const porto = () => [card(1, "Porto", 3, 10)];
    const month = (value: string, [sums, paid]: [DaySum[], Payment[]]) =>
      withBills(value, opening(), sums, porto(), paid, "2026-11-20");

    const november = month("2026-11", paying("30"));
    const december = month("2026-12", paying("30"));
    const [bothSums, bothPaid] = paying("30");
    const settled = month("2026-12", [
      [...bothSums, sum("2026-12-10", "bill", "60")],
      [...bothPaid, payment(1, 10, "60", "2026-12-10")],
    ]);
    const overpaid = month("2026-12", paying("70"));

    expect(faturaRows(november)).toEqual([["Porto", "30.00", "2026-11-10", true, true, false]]);
    expect(faturaRows(december)).toEqual([["Porto", "60.00", "2026-12-10", true, false, false]]);
    expect(december.projected_balance).toBe("910.00");
    expect(day(settled, 30).balance).toBe("910.00");
    expect(settled.projected_balance).toBe("910.00");
    expect(firstRow(overpaid).amount).toBe("40.00");
    expect(overpaid.projected_balance).toBe("890.00");
  });

  it("d28_a_card_id_without_a_card_counts_on_its_date", () => {
    const month = withBills(
      "2026-11",
      settings("1000", "2026-11-01"),
      [spend("2026-11-02", 7, "20"), spend("2026-10-30", 7, "5")],
      [card(1, "Porto", 3, 10)],
      [],
      "2026-11-05",
    );

    expect(day(month, 1).daily).toBe("20.00");
    expect(day(month, 1).balance).toBe("980.00");
    expect(day(month, 0).balance).toBe("1000.00");
    expect(month.bills_of_month).toEqual([]);
  });

  it("sol119_a_card_fatura_carries_a_partial_payment_and_lists_six_months_ahead", () => {
    const bills = [card(1, "Porto", 3, 10)];
    const sums = [spend("2026-11-02", 1, "50"), spend("2026-11-04", 1, "30"), spend("2027-01-10", 1, "20")];
    const payments = [payment(1, 9, "20", "2026-11-10")];
    const all = faturas(bills, sums, payments, billMonths([]), "2026-11-01", "2026-11-05");
    const entries = [purchase("2026-11-02", 1, "50"), purchase("2026-11-04", 1, "30")];
    const [porto] = bills as [MonthBill];

    const november = cardFatura(porto, "2026-11-01", all, payments, entries);
    const december = cardFatura(porto, "2026-12-01", all, payments, entries);

    expect([november.total, november.carried, november.paid]).toEqual(["50.00", "0.00", "20.00"]);
    expect([december.total, december.carried, december.paid]).toEqual(["60.00", "30.00", "0.00"]);
    expect(december.month).toBe("2026-12");
    expect(december.ahead.map((ahead) => [ahead.month, ahead.total])).toEqual([
      ["2027-01", "0.00"],
      ["2027-02", "20.00"],
      ["2027-03", "0.00"],
      ["2027-04", "0.00"],
      ["2027-05", "0.00"],
      ["2027-06", "0.00"],
    ]);
  });

  it("sol119_a_month_before_the_opening_is_refused", () => {
    expect(slug(() => checkOpening("2026-10-01", "2026-11-15"))).toBe("month-before-opening");
    expect(slug(() => checkOpening("2026-11-01", "2026-11-15"))).toBe("none");
  });
});

describe("months domain: bills", () => {
  it("bill_rule_1_an_unpaid_bill_lowers_the_projection", () => {
    const month = withBills(
      "2026-11",
      settings("1000", "2026-11-01"),
      [],
      [bill(1, "Aluguel", "2259.56", 5)],
      [],
      "2026-11-05",
    );

    expect(month.days.at(-1)?.balance).toBe("1000.00");
    expect(month.projected_balance).toBe("-1259.56");
    expect(month.projected_tier).toBe("red");
    expect(month.bills_of_month).toEqual([
      {
        bill_id: uuid(1),
        name: "Aluguel",
        icon: "home",
        color: "cat-6",
        amount: "2259.56",
        due_date: "2026-11-05",
        paid: false,
        payment_date: null,
        transaction_id: null,
        overdue: false,
        lands_on: "2026-11-05",
        is_card: false,
        installment: null,
        installments: null,
        variable: false,
        adjusted: false,
        skipped: false,
      },
    ]);
  });

  it("bill_rules_2_and_3_a_paid_bill_is_in_the_ledger_only", () => {
    const month = withBills(
      "2026-11",
      settings("1000", "2026-11-01"),
      [sum("2026-11-05", "bill", "2300")],
      [bill(1, "Aluguel", "2259.56", 5)],
      [payment(1, 9, "2300", "2026-11-05")],
      "2026-11-20",
    );

    expect(month.projected_balance).toBe("-1300.00");
    expect(month.projected_balance).toBe(month.days.at(-1)?.balance);
    const paid = firstRow(month);
    expect([paid.paid, paid.overdue]).toEqual([true, false]);
    expect(paid.transaction_id).toBe(uuid(9));
    expect(paid.amount).toBe("2300.00");
    expect(paid.lands_on).toBeNull();
    expect(month.days.every((each) => each.projected_balance === each.balance)).toBe(true);
  });

  it("bill_rule_7_a_bill_reads_skipped_from_the_day_after_the_due_date", () => {
    const bills = () => [bill(1, "Luz", "100", 5), bill(2, "Internet", "100", 6)];
    const on = (today: string) =>
      withBills("2026-11", settings("0", "2026-11-01"), [], bills(), [], today).bills_of_month.map(
        (row) => row.skipped,
      );

    expect(on("2026-11-05")).toEqual([false, false]);
    expect(on("2026-11-06")).toEqual([true, false]);
    expect(on("2026-11-07")).toEqual([true, true]);
  });

  it("d56_a_months_own_amount_is_what_it_owes_and_other_months_keep_the_bills", () => {
    const rent = () => bill(1, "Aluguel", "1045.26", 24);
    const december = withMonths(
      "2026-12",
      settings("1000", "2026-11-01"),
      [],
      [rent()],
      [adjusted(1, "2026-12-01", "1100.00")],
      [],
      "2026-11-20",
    );
    const row = firstRow(december);
    expect([row.amount, row.adjusted, row.skipped]).toEqual(["1100.00", true, false]);
    expect(december.projected_balance).toBe("-1145.26");

    const january = withMonths(
      "2027-01",
      settings("1000", "2026-11-01"),
      [],
      [rent()],
      [adjusted(1, "2026-12-01", "1100.00")],
      [],
      "2026-11-20",
    );
    expect([firstRow(january).amount, firstRow(january).adjusted]).toEqual(["1045.26", false]);
  });

  it("d56_a_skipped_month_stays_listed_and_counts_nowhere", () => {
    const month = withMonths(
      "2026-11",
      settings("1000", "2026-11-01"),
      [],
      [bill(1, "Aluguel", "1045.26", 24)],
      [skipped(1, "2026-11-01")],
      [],
      "2026-11-27",
    );
    const row = firstRow(month);
    expect([row.skipped, row.overdue, row.lands_on, row.paid]).toEqual([true, false, null, false]);
    expect(row.amount).toBe("1045.26");
    expect(month.projected_balance).toBe("1000.00");
    expect(month.days.every((each) => each.projected_balance === "1000.00")).toBe(true);

    const next = withMonths(
      "2026-12",
      settings("1000", "2026-11-01"),
      [],
      [bill(1, "Aluguel", "1045.26", 24)],
      [skipped(1, "2026-11-01")],
      [],
      "2026-12-02",
    );
    expect(
      next.bills_of_month.every((each) => each.due_date !== "2026-11-24"),
      "never carried",
    ).toBe(true);
  });

  it("d56_a_payment_wins_over_the_override", () => {
    const month = withMonths(
      "2026-11",
      settings("1000", "2026-11-01"),
      [],
      [bill(1, "Aluguel", "1045.26", 24)],
      [{ ...skipped(1, "2026-11-01"), amount: "1100.00" }],
      [payment(1, 9, "1050.00", "2026-11-24")],
      "2026-11-27",
    );
    const row = firstRow(month);
    expect([row.paid, row.amount, row.adjusted, row.skipped]).toEqual([true, "1050.00", false, false]);
  });

  it("d56_skipping_a_parcela_keeps_the_other_numbers", () => {
    // Parcela 10 in July 2027: December is 3/10, January 4/10.
    const fies: MonthBill = { ...bill(1, "FIES", "300", 10), last_month: "2027-07-01", installments: 10 };
    const january = withMonths(
      "2027-01",
      settings("1000", "2026-11-01"),
      [],
      [fies],
      [skipped(1, "2026-12-01")],
      [],
      "2026-11-27",
    );
    expect(firstRow(january).installment).toBe(4);
  });

  it("bill_rule_8_a_past_month_lists_its_unpaid_bills_skipped_and_projects_its_balance", () => {
    const month = withBills(
      "2026-12",
      settings("1000", "2026-11-01"),
      [sum("2026-12-10", "bill", "50")],
      [bill(1, "Luz", "120", 31), bill(2, "Internet", "50", 10)],
      [payment(2, 9, "50", "2026-12-10")],
      "2027-01-15",
    );

    expect(month.bills_of_month.map((row) => [row.due_date, row.paid, row.skipped])).toEqual([
      ["2026-12-31", false, true],
      ["2026-12-10", true, false],
    ]);
    expect(month.projected_balance).toBe("950.00");
    expect(month.projected_tier).toBe("yellow");
    expect(month.bills_of_month.every((row) => row.lands_on === null)).toBe(true);
    expect(
      month.days.every((each) => each.projected_balance === each.balance && each.projected_tier === each.tier),
    ).toBe(true);
  });

  it("bill_rule_13_the_projected_tier_uses_the_daily_thresholds", () => {
    const tiers = ["500.01", "500", "1500.01"].map(
      (amount) =>
        withBills("2026-11", settings("1500", "2026-11-01"), [], [bill(1, "Luz", amount, 5)], [], "2026-11-01")
          .projected_tier,
    );

    expect(tiers).toEqual(["yellow", "light_green", "light_red"]);
  });

  it("forecast_rule_1_the_owners_november_turns_red_on_the_23rd_and_back_on_the_30th", () => {
    const month = withBills(
      "2026-11",
      settings("6150", "2026-11-01"),
      [sum("2026-11-23", "bill", "1925"), sum("2026-11-25", "daily", "241"), sum("2026-11-30", "income", "4575")],
      [bill(1, "Cartão", "4900", 23), bill(2, "Financiamento", "2000", 28), bill(3, "Condomínio", "1168", 30)],
      [],
      "2026-11-10",
    );
    const projectedOn = (dayOfMonth: number) => {
      const found = day(month, dayOfMonth - 1);
      return [found.projected_balance, found.projected_tier];
    };

    expect(month.days.slice(0, 22).every((each) => each.projected_balance === each.balance)).toBe(true);
    expect(projectedOn(22)).toEqual(["6150.00", "green"]);
    expect(projectedOn(23)).toEqual(["-675.00", "red"]);
    expect(projectedOn(25)).toEqual(["-916.00", "red"]);
    expect(projectedOn(28)).toEqual(["-2916.00", "red"]);
    expect(projectedOn(30)).toEqual(["491.00", "yellow"]);
    expect(day(month, 22).balance).toBe("4225.00");
    expect(day(month, 29).balance).toBe("8559.00");
    expect(month.projected_balance).toBe(day(month, 29).projected_balance);
    expect(month.bills_of_month.map((row) => row.lands_on)).toEqual(["2026-11-23", "2026-11-28", "2026-11-30"]);
  });

  it("forecast_rule_2_a_past_due_bill_never_lands", () => {
    const month = withBills(
      "2026-11",
      settings("1200", "2026-11-01"),
      [],
      [bill(1, "Aluguel", "1800", 10)],
      [],
      "2026-11-20",
    );
    const aluguel = firstRow(month);

    expect([aluguel.skipped, aluguel.overdue, aluguel.lands_on]).toEqual([true, false, null]);
    expect(month.days.every((each) => each.projected_balance === "1200.00")).toBe(true);
    expect(month.projected_balance).toBe("1200.00");
  });

  it("forecast_rule_7_a_bill_due_before_the_opening_date_is_already_in_the_opening_balance", () => {
    const month = withBills(
      "2026-11",
      settings("1000", "2026-11-20"),
      [],
      [bill(1, "Aluguel", "1600", 5)],
      [],
      "2026-11-20",
    );
    const aluguel = firstRow(month);

    expect([aluguel.paid, aluguel.overdue, aluguel.lands_on]).toEqual([false, false, null]);
    expect(day(month, 19).projected_balance).toBe("1000.00");
    expect(day(month, 29).projected_balance).toBe("1000.00");
    expect(month.projected_balance).toBe("1000.00");
  });

  it("forecast_rule_2_a_bill_due_today_lands_today_without_being_overdue", () => {
    const month = withBills("2026-11", settings("0", "2026-11-01"), [], [bill(1, "Luz", "100", 10)], [], "2026-11-10");
    const luz = firstRow(month);

    expect([luz.overdue, luz.lands_on]).toEqual([false, "2026-11-10"]);
    expect(day(month, 8).projected_balance).toBe("0.00");
    expect(day(month, 9).projected_balance).toBe("-100.00");
  });

  it("forecast_a_late_due_day_lands_on_the_last_day_of_a_coming_month", () => {
    const month = withBills(
      "2027-02",
      settings("1000", "2026-11-01"),
      [],
      [bill(1, "Cartão", "300", 29)],
      [],
      "2026-11-10",
    );

    expect(month.days).toHaveLength(28);
    expect(firstRow(month).lands_on).toBe("2027-02-28");
    expect(day(month, 26).projected_balance).toBe("100.00");
    expect([day(month, 27).projected_balance, day(month, 27).projected_tier]).toEqual(["-200.00", "light_red"]);
    expect(month.projected_balance).toBe(day(month, 27).projected_balance);
  });

  it("sol55_last_months_unpaid_bill_stays_in_its_own_month", () => {
    const month = (value: string) =>
      withBills(
        value,
        settings("1200", "2026-10-01"),
        [sum("2026-11-10", "bill", "1800")],
        [bill(1, "Aluguel", "1800", 10)],
        [payment(1, 9, "1800", "2026-11-10")],
        "2026-11-20",
      );
    const november = month("2026-11");
    const october = month("2026-10");

    expect(november.bills_of_month.map((row) => [row.due_date, row.paid])).toEqual([["2026-11-10", true]]);
    expect(day(november, 18).projected_balance).toBe("-600.00");
    expect(day(november, 29).projected_balance).toBe("-600.00");
    expect(november.projected_balance).toBe("-600.00");
    expect(october.bills_of_month.map((row) => [row.due_date, row.amount, row.paid, row.skipped])).toEqual([
      ["2026-10-10", "1800.00", false, true],
    ]);
    expect(october.projected_balance).toBe("1200.00");
  });

  it("sol55_a_month_owes_its_own_bills_and_none_from_since_the_opening_date", () => {
    const made = (id: number, name: string, dueDay: number, on: string): MonthBill => ({
      ...bill(id, name, "100", dueDay),
      active_since: on,
    });
    const month = withBills(
      "2026-11",
      settings("1000", "2026-10-15"),
      [],
      [made(1, "Luz", 10, "2026-01-01"), made(2, "Internet", 20, "2026-10-25"), made(3, "Gás", 25, "2026-10-01")],
      [],
      "2026-11-05",
    );

    expect(month.bills_of_month.map((row) => row.due_date)).toEqual(["2026-11-10", "2026-11-20", "2026-11-25"]);
    expect(day(month, 4).projected_balance).toBe("1000.00");
    expect(month.projected_balance).toBe("700.00");
  });

  it("sol55_unpaid_months_never_land_later_and_a_past_month_never_moves", () => {
    const bills = () => [bill(1, "Luz", "100", 5)];
    const november = withBills("2026-11", settings("1000", "2026-09-01"), [], bills(), [], "2026-11-03");
    const october = withBills("2026-10", settings("1000", "2026-09-01"), [], bills(), [], "2026-11-03");

    expect(november.bills_of_month.map((row) => row.due_date)).toEqual(["2026-11-05"]);
    expect(day(november, 1).projected_balance).toBe("1000.00");
    expect(day(november, 2).projected_balance).toBe("1000.00");
    expect(day(november, 4).projected_balance).toBe("900.00");
    expect(october.bills_of_month).toHaveLength(1);
    expect(october.days.every((each) => each.projected_balance === each.balance)).toBe(true);
  });

  it("sol55_a_resumed_bill_owes_nothing_from_its_pause", () => {
    const resumed = () => [since(1, "Luz", 5, "2026-11-10"), since(2, "Aluguel", 10, "2026-11-10")];
    const opening = () => settings("1000", "2026-01-01");
    const november = withBills("2026-11", opening(), [], resumed(), [], "2026-11-10");
    const october = withBills("2026-10", opening(), [], resumed(), [], "2026-11-10");

    expect(rows(november)).toEqual([
      ["2026-11-05", false, null],
      ["2026-11-10", false, "2026-11-10"],
    ]);
    expect(november.projected_balance).toBe("900.00");
    expect(october.bills_of_month.every((row) => !row.overdue)).toBe(true);
    expect(october.projected_balance).toBe("1000.00");
  });

  it("sol55_a_bill_owes_only_from_a_due_date_on_or_after_active_since", () => {
    const bills = () => [since(1, "Luz", 10, "2026-11-20"), since(2, "Gás", 20, "2026-11-20")];
    const opening = () => settings("1000", "2026-11-01");
    const november = withBills("2026-11", opening(), [], bills(), [], "2026-11-20");
    const december = withBills("2026-12", opening(), [], bills(), [], "2026-11-20");

    expect(rows(november)).toEqual([
      ["2026-11-10", false, null],
      ["2026-11-20", false, "2026-11-20"],
    ]);
    expect(day(november, 19).projected_balance).toBe("900.00");
    expect(november.projected_balance).toBe("900.00");
    expect(day(december, 0).projected_balance).toBe("900.00");
    expect(december.projected_balance).toBe("700.00");
  });

  it("d35_a_bill_owes_up_to_its_last_month_and_lists_nothing_after", () => {
    const stopped = (): MonthBill => ({ ...since(1, "Inglês", 20, "2026-01-01"), last_month: "2026-11-01" });
    const opening = () => settings("1000", "2026-11-01");
    const november = withBills("2026-11", opening(), [], [stopped()], [], "2026-11-12");
    const december = withBills("2026-12", opening(), [], [stopped()], [], "2026-11-12");

    expect(rows(november)).toEqual([["2026-11-20", false, "2026-11-20"]]);
    expect(december.bills_of_month).toEqual([]);
    expect(december.projected_balance).toBe("900.00");
  });

  it("d35_the_forecast_stops_at_the_last_month", () => {
    const stopped: MonthBill = { ...since(1, "Inglês", 20, "2026-01-01"), last_month: "2026-12-01" };
    const coming = ahead(settings("1000", "2026-09-01"), [], [stopped], "2026-11-12");

    expect(at(coming, "2026-12-19")[0]).toBe("900.00");
    expect(at(coming, "2026-12-20")[0]).toBe("800.00");
    expect(coming.days.at(-1)?.projected_balance).toBe("800.00");
  });

  it("d35_each_row_holds_the_parcela_of_its_own_month", () => {
    const fies: MonthBill = { ...since(1, "Fies", 20, "2026-01-01"), last_month: "2026-11-01", installments: 6 };
    const parcela = (month: string) =>
      withBills(month, settings("1000", "2026-10-01"), [], [fies], [], "2026-11-12").bills_of_month.map((row) => [
        row.due_date,
        row.installment,
        row.installments,
      ]);

    expect(parcela("2026-10")).toEqual([["2026-10-20", 5, 6]]);
    expect(parcela("2026-11")).toEqual([["2026-11-20", 6, 6]]);
  });

  it("sol55_a_due_day_31_lands_on_each_months_last_day", () => {
    const landed = ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03"].map((value) => {
      const month = withBills(
        value,
        settings("1000", "2026-11-01"),
        [],
        [bill(1, "Cartão", "100", 31)],
        [],
        "2026-11-05",
      );
      return [firstRow(month).due_date, firstRow(month).lands_on, month.projected_balance];
    });

    expect(landed).toEqual([
      ["2026-11-30", "2026-11-30", "900.00"],
      ["2026-12-31", "2026-12-31", "800.00"],
      ["2027-01-31", "2027-01-31", "700.00"],
      ["2027-02-28", "2027-02-28", "600.00"],
      ["2027-03-31", "2027-03-31", "500.00"],
    ]);
  });
});

describe("months domain: nothing is owed after its due day (SOL-295)", () => {
  const c6 = card(1, "C6", 5, 15);
  const luz = (): MonthBill => ({ ...bill(2, "Luz", "180", 10), variable: true });
  const opening = () => settings("1000", "2026-10-01");
  const november = spend("2026-11-01", 1, "500");
  const december = spend("2026-11-10", 1, "100");
  const partPaid = payment(1, 9, "300", "2026-11-15");
  const listed = (month: MonthView) =>
    month.bills_of_month.map((row) => [row.due_date, row.amount, row.skipped, row.overdue, row.lands_on]);
  const total = (all: ReturnType<typeof faturas>, month: string) => all.get(`${c6.id}|${month}`)?.toFixed(2) ?? "0.00";

  it("sol295_a_conta_due_yesterday_reads_skipped_and_leaves_the_projection", () => {
    const on = (today: string) => withBills("2026-11", opening(), [], [luz()], [], today);

    expect(listed(on("2026-11-10"))).toEqual([["2026-11-10", "180.00", false, false, "2026-11-10"]]);
    expect(projected(on("2026-11-10"), "2026-11-10")[0]).toBe("820.00");
    expect(on("2026-11-10").projected_balance).toBe("820.00");
    expect(listed(on("2026-11-11"))).toEqual([["2026-11-10", "180.00", true, false, null]]);
    expect(on("2026-11-11").projected_balance).toBe("1000.00");
    expect(at(ahead(opening(), [], [luz()], "2026-11-11"), "2026-12-09")[0]).toBe("1000.00");
  });

  it("sol295_an_open_past_fatura_carries_whole", () => {
    const sums = [november, december];
    const month = (value: string) => withBills(value, opening(), sums, [c6], [], "2026-11-16");
    const all = faturas([c6], sums, [], billMonths([]), "2026-10-01", "2026-11-16");
    const fatura = cardFatura(c6, "2026-12-01", all, [], [purchase("2026-11-10", 1, "100")]);

    expect(listed(month("2026-11"))).toEqual([["2026-11-15", "500.00", true, false, null]]);
    expect(month("2026-11").projected_balance).toBe("1000.00");
    expect(listed(month("2026-12"))).toEqual([["2026-12-15", "600.00", false, false, "2026-12-15"]]);
    expect(month("2026-12").projected_balance).toBe("400.00");
    expect([fatura.total, fatura.carried, fatura.paid]).toEqual(["600.00", "500.00", "0.00"]);
  });

  it("sol295_a_fatura_due_today_is_still_owed_and_carries_nothing", () => {
    const month = withBills("2026-12", opening(), [november, december], [c6], [], "2026-11-15");

    expect(listed(month)).toEqual([["2026-12-15", "100.00", false, false, "2026-12-15"]]);
    expect(month.projected_balance).toBe("400.00");
  });

  it("sol295_a_carry_crosses_a_paid_month", () => {
    const sums = [spend("2027-03-02", 1, "500"), spend("2027-04-02", 1, "300")];
    const paid = [payment(1, 9, "300", "2027-04-15")];
    const all = faturas([c6], sums, paid, billMonths([]), "2027-03-01", "2027-04-20");

    expect(["2027-03-01", "2027-04-01", "2027-05-01", "2027-06-01"].map((month) => total(all, month))).toEqual([
      "500.00",
      "800.00",
      "500.00",
      "0.00",
    ]);
  });

  it("sol295_a_fatura_due_before_the_opening_never_carries", () => {
    const sums = [spend("2026-11-01", 1, "90")];
    const month = withBills("2026-12", settings("1000", "2026-11-20"), sums, [c6], [], "2026-11-25");

    expect(month.bills_of_month).toEqual([]);
    expect(month.projected_balance).toBe("1000.00");
  });

  it("sol295_a_part_paid_fatura_carries_the_rest", () => {
    const sums = [november, december, sum("2026-11-15", "bill", "300")];
    const month = (value: string) => withBills(value, opening(), sums, [c6], [partPaid], "2026-11-16");

    expect(month("2026-11").balance_today).toBe("700.00");
    expect(listed(month("2026-12"))).toEqual([["2026-12-15", "300.00", false, false, "2026-12-15"]]);
    expect(month("2026-12").projected_balance).toBe("400.00");
  });

  it("sol295_a_skipped_fatura_carries_whole", () => {
    for (const today of ["2026-11-10", "2026-11-16"]) {
      const skip = [skipped(1, "2026-11-01")];
      const month = (value: string) => withMonths(value, opening(), [november, december], [c6], skip, [], today);

      expect(listed(month("2026-11")), today).toEqual([["2026-11-15", "500.00", true, false, null]]);
      expect(listed(month("2026-12")), today).toEqual([["2026-12-15", "600.00", false, false, "2026-12-15"]]);
      expect(month("2026-12").projected_balance, today).toBe("400.00");
    }
  });

  it("sol295_a_month_taken_as_full_carries_nothing", () => {
    const sums = [november, december];
    const isNovember = (key: string) => key === `${c6.id}|2026-11-01`;
    const all = (payments: Payment[]) =>
      faturas([c6], sums, payments, billMonths([]), "2026-10-01", "2026-11-16", isNovember);

    expect([total(all([]), "2026-11-01"), total(all([]), "2026-12-01")]).toEqual(["500.00", "100.00"]);
    expect(total(all([partPaid]), "2026-12-01")).toBe("100.00");
  });

  it("sol295_a_past_month_projects_its_balance", () => {
    const month = withBills(
      "2026-11",
      opening(),
      [november, sum("2026-11-20", "daily", "40")],
      [luz(), c6],
      [],
      "2026-12-02",
    );

    expect(month.projected_balance).toBe("960.00");
    expect(month.days.every((each) => each.projected_balance === each.balance)).toBe(true);
    expect(month.bills_of_month.map((row) => row.skipped)).toEqual([true, true]);
  });

  it("sol295_a_variable_conta_settles_on_its_due_day", () => {
    expect(autoPaid(luz(), billMonths([]), "2026-10-20", "2026-10-01", "2026-11-10")).toEqual(["2026-11-10"]);
  });
});

describe("months domain: the paid month (SOL-290)", () => {
  const opening = () => settings("1000", "2026-12-01");
  const luz = (): MonthBill => ({ ...bill(1, "Luz", "100", 28), variable: true });
  const paidInJanuary = () => [sum("2027-01-04", "bill", "100")];
  const forDecember = () => [payment(1, 9, "100", "2027-01-04", "2026-12-01")];
  const luzIn = (month: string, today: string) =>
    withBills(month, opening(), paidInJanuary(), [luz()], forDecember(), today);
  const settledRows = (month: MonthView) =>
    month.bills_of_month.map((row) => [row.due_date, row.paid, row.payment_date, row.overdue, row.lands_on]);
  const decemberRow = ["2026-12-28", true, "2027-01-04", false, null];

  it("sol290_a_payment_settles_its_paid_month_and_drops_on_its_date", () => {
    const december = luzIn("2026-12", "2026-12-30");
    const january = luzIn("2027-01", "2026-12-30");

    expect(december.balance_today).toBe("1000.00");
    expect(december.projected_balance).toBe("1000.00");
    expect(settledRows(december)).toEqual([decemberRow]);
    expect(["2027-01-03", "2027-01-04", "2027-01-28"].map((date) => projected(january, date)[0])).toEqual([
      "1000.00",
      "900.00",
      "800.00",
    ]);
    expect(settledRows(january)).toEqual([["2027-01-28", false, null, false, "2027-01-28"]]);
  });

  it("sol290_the_forecast_drops_once_on_the_payments_date", () => {
    const year = forecast({
      settings: opening(),
      sums: paidInJanuary(),
      bills: [luz()],
      billMonths: [],
      payments: forDecember(),
      today: "2026-12-30",
    });

    expect(["2026-12-30", "2027-01-03", "2027-01-04", "2027-01-28"].map((date) => at(year, date)[0])).toEqual([
      "1000.00",
      "1000.00",
      "900.00",
      "800.00",
    ]);
  });

  it("sol290_the_current_month_lists_an_earlier_month_paid_ahead_until_its_date", () => {
    const januaryRow = ["2027-01-28", false, null, false, "2027-01-28"];
    const before = luzIn("2027-01", "2027-01-02");
    const onTheDate = luzIn("2027-01", "2027-01-04");

    expect(before.balance_today).toBe("1000.00");
    expect(settledRows(before)).toEqual([decemberRow, januaryRow]);
    expect(before.bills_of_month[0]).toMatchObject({ amount: "100.00", transaction_id: uuid(9) });
    expect(settledRows(luzIn("2026-12", "2027-01-02"))).toEqual([decemberRow]);
    expect(onTheDate.balance_today).toBe("900.00");
    expect(settledRows(onTheDate)).toEqual([januaryRow]);
  });

  it("sol290_an_early_payment_settles_the_next_month_and_leaves_this_one_open", () => {
    const early = (month: string) =>
      withBills(
        month,
        opening(),
        [sum("2026-12-27", "bill", "100")],
        [luz()],
        [payment(1, 9, "100", "2026-12-27", "2027-01-01")],
        "2026-12-27",
      );

    expect(early("2026-12").balance_today).toBe("900.00");
    expect(settledRows(early("2026-12"))).toEqual([["2026-12-28", false, null, false, "2026-12-28"]]);
    expect(settledRows(early("2027-01"))).toEqual([["2027-01-28", true, "2026-12-27", false, null]]);
  });

  it("sol290_a_partial_fatura_paid_next_month_carries_once", () => {
    const porto = card(1, "Porto", 3, 10);
    const sums = [spend("2026-11-10", 1, "500"), sum("2027-01-04", "bill", "300")];
    const payments = [payment(1, 9, "300", "2027-01-04", "2026-12-01")];
    const all = faturas([porto], sums, payments, billMonths([]), "2026-11-01", "2027-01-05");
    const december = cardFatura(porto, "2026-12-01", all, payments, [purchase("2026-11-10", 1, "500")]);
    const january = cardFatura(porto, "2027-01-01", all, payments, []);
    const month = withBills("2027-01", settings("1000", "2026-11-01"), sums, [porto], payments, "2027-01-05");

    expect([december.total, december.carried, december.paid]).toEqual(["500.00", "0.00", "300.00"]);
    expect([january.total, january.carried, january.paid]).toEqual(["200.00", "200.00", "0.00"]);
    expect(faturaRows(month)).toEqual([["Porto", "200.00", "2027-01-10", true, false, false]]);
    expect(month.projected_balance).toBe("500.00");
  });

  it("sol290_a_payment_wins_over_a_skipped_month", () => {
    const december = withMonths(
      "2026-12",
      opening(),
      paidInJanuary(),
      [luz()],
      [skipped(1, "2026-12-01")],
      forDecember(),
      "2026-12-30",
    );

    expect(december.bills_of_month).toMatchObject([{ paid: true, skipped: false }]);
  });

  it("sol290_the_parcela_is_the_paid_months", () => {
    const plan = { ...luz(), last_month: "2027-02-01", installments: 3 };
    const january = withBills("2027-01", opening(), paidInJanuary(), [plan], forDecember(), "2027-01-02");

    expect(january.bills_of_month.map((row) => row.installment)).toEqual([1, 2]);
  });
});

describe("months domain: balance", () => {
  it("rule_1_the_balance_walks_the_ledger_day_by_day", () => {
    const month = view(
      "2026-11",
      settings("1000", "2026-11-01"),
      [sum("2026-11-02", "income", "500"), sum("2026-11-03", "bill", "300"), sum("2026-11-03", "daily", "50")],
      "2026-11-05",
    );

    expect(month.month).toBe("2026-11");
    expect(month.days).toHaveLength(30);
    expect(balances(month).slice(0, 4)).toEqual(["1000.00", "1500.00", "1150.00", "1150.00"]);
    expect([day(month, 2).income, day(month, 2).bills, day(month, 2).daily]).toEqual(["0.00", "300.00", "50.00"]);
    expect(day(month, 1).income).toBe("500.00");
    expect(month.bills_of_month).toEqual([]);
    expect(month.days.every((each) => each.projected_balance === each.balance)).toBe(true);
  });

  it("the_saving_rate_is_saved_over_income_with_one_decimal", () => {
    const at = (saved: string, income: string) =>
      monthView({
        month: "2026-11-01",
        settings: settings("0", "2026-11-01"),
        sums: [],
        bills: [],
        billMonths: [],
        payments: [],
        spending: spending(income, "1000", saved),
        today: "2026-11-05",
      });

    const month = at("400.55", "3000");

    expect(month.totals).toEqual({ income: "3000.00", spent: "1000.00", saved: "400.55", performance: "1599.45" });
    expect(month.savings.saved).toBe("400.55");
    expect(month.savings.rate_pct).toBe("13.4");
    expect(at("1", "8").savings.rate_pct).toBe("12.5");
    expect(at("-50", "1000").savings.rate_pct).toBe("-5.0");
  });

  it("a_resgate_is_withdrawn_not_income_and_still_returns_to_the_balance", () => {
    const month = view(
      "2026-11",
      settings("100", "2026-11-01"),
      [sum("2026-11-02", "income", "1000"), sum("2026-11-03", "bill", "4420"), resgate("2026-11-10", "50")],
      "2026-11-20",
    );

    const tenth = day(month, 9);
    expect([tenth.income, tenth.withdrawn, tenth.balance]).toEqual(["0.00", "50.00", "-3270.00"]);
    expect(day(month, 2).withdrawn).toBe("0.00");
    expect(month.balance_today).toBe("-3270.00");
  });

  it("rule_2_income_and_bill_of_the_same_amount_cancel_on_the_day", () => {
    const month = view(
      "2026-11",
      settings("1000", "2026-11-01"),
      [sum("2026-11-02", "income", "715"), sum("2026-11-02", "bill", "715")],
      "2026-11-05",
    );

    expect(day(month, 1).balance).toBe("1000.00");
    expect([day(month, 1).income, day(month, 1).bills]).toEqual(["715.00", "715.00"]);
  });

  it("rules_3_and_4_lower_bounds_are_inclusive", () => {
    const thresholds = settings("0", "2026-11-01");
    for (const [balance, expected] of [
      ["-500.01", "red"],
      ["-500", "light_red"],
      ["-0.01", "light_red"],
      ["0", "yellow"],
      ["999.99", "yellow"],
      ["1000", "light_green"],
      ["1999.99", "light_green"],
      ["2000", "green"],
    ] as const) {
      expect(tier(new Money(balance), thresholds), balance).toBe(expected);
    }
  });

  it("rule_5_the_balance_carries_into_the_next_month", () => {
    const sums = () => [sum("2026-11-10", "daily", "680"), sum("2026-12-01", "daily", "20")];
    const opening = settings("1000", "2026-11-01");

    const november = view("2026-11", opening, sums(), "2026-12-05");
    const december = view("2026-12", opening, sums(), "2026-12-05");

    expect(november.projected_balance).toBe("320.00");
    expect(day(december, 0).balance).toBe("300.00");
    expect(day(december, 0).daily).toBe("20.00");
  });

  it("rule_6_the_balance_carries_into_the_next_year", () => {
    const january = view(
      "2027-01",
      settings("0", "2026-12-01"),
      [sum("2026-12-31", "bill", "80"), sum("2027-01-01", "income", "5000")],
      "2027-01-15",
    );

    expect(day(january, 0).balance).toBe("4920.00");
    expect(day(january, 0).tier).toBe("green");
    expect(day(january, 0).income).toBe("5000.00");
  });

  it("rule_8_a_future_month_repeats_the_last_known_balance", () => {
    const march = view("2027-03", settings("1000", "2026-11-01"), [sum("2026-11-03", "daily", "50")], "2026-11-05");

    expect(march.days).toHaveLength(31);
    expect(march.days.every((each) => each.balance === "950.00" && each.is_future && !each.is_today)).toBe(true);
    expect(march.balance_today).toBe("950.00");
  });

  it("rule_9_a_negative_opening_without_entries_stays_red", () => {
    const month = view("2026-11", settings("-1200", "2026-11-01"), [], "2026-11-05");

    expect(month.days.every((each) => each.balance === "-1200.00" && each.tier === "red")).toBe(true);
    expect([month.balance_today_tier, month.projected_tier]).toEqual(["red", "red"]);
  });

  it("rule_14_balance_today_depends_on_where_the_month_sits", () => {
    const sums = () => [sum("2026-11-02", "income", "500"), sum("2026-11-10", "daily", "100")];
    const opening = () => settings("1000", "2026-11-01");

    const current = view("2026-11", opening(), sums(), "2026-11-05");
    const past = view("2026-11", opening(), sums(), "2026-12-10");
    const future = view("2026-12", opening(), sums(), "2026-11-05");

    expect(current.balance_today).toBe("1500.00");
    expect(current.balance_today_tier).toBe("light_green");
    expect(current.projected_balance).toBe("1400.00");
    expect(current.days.filter((each) => each.is_today).map((each) => each.date)).toEqual(["2026-11-05"]);
    expect([day(current, 4).is_future, day(current, 5).is_future]).toEqual([false, true]);
    expect(past.balance_today).toBe("1400.00");
    expect(past.days.every((each) => !each.is_today && !each.is_future)).toBe(true);
    expect(future.balance_today).toBe("1500.00");
    expect(day(future, 0).balance).toBe("1400.00");
  });

  it("rule_15_a_month_without_income_performs_at_minus_spent_and_saved", () => {
    const month = monthView({
      month: "2026-11-01",
      settings: settings("1000", "2026-11-01"),
      sums: [],
      bills: [],
      billMonths: [],
      payments: [],
      spending: spending("0", "150", "20"),
      today: "2026-11-05",
    });

    expect(month.totals.performance).toBe("-170.00");
    expect(month.savings.rate_pct).toBeNull();
  });

  it("days_before_the_opening_date_show_the_opening_balance", () => {
    const month = view("2026-11", settings("1000", "2026-11-05"), [sum("2026-11-05", "income", "10")], "2026-11-06");

    expect(balances(month).slice(0, 6)).toEqual(["1000.00", "1000.00", "1000.00", "1000.00", "1010.00", "1010.00"]);
  });
});

describe("months domain: forecast (D16)", () => {
  it("d56_the_forecast_lands_the_override_and_never_a_skipped_month", () => {
    const run = (overrides: BillMonth[]) =>
      forecast({
        settings: settings("1000", "2026-11-01"),
        sums: [],
        bills: [bill(1, "Aluguel", "1000", 28)],
        billMonths: overrides,
        payments: [],
        today: "2026-11-27",
      });

    const adjustedRun = run([adjusted(1, "2026-12-01", "400")]);
    expect(at(adjustedRun, "2026-12-28")[0]).toBe("-400.00");
    const skippedRun = run([skipped(1, "2026-12-01")]);
    expect(at(skippedRun, "2026-12-28")[0]).toBe("0.00");
    expect(at(skippedRun, "2027-01-28")[0]).toBe("-1000.00");
  });

  it("sol51_the_horizon_runs_from_today_to_the_end_of_the_eleventh_month_after", () => {
    const flat = ahead(settings("1000", "2026-11-01"), [], [], "2026-11-10");

    expect(flat.today).toBe("2026-11-10");
    expect(flat.days).toHaveLength(356);
    expect(flat.days[0]?.date).toBe("2026-11-10");
    expect(flat.days.at(-1)?.date).toBe("2027-10-31");
    expect(
      flat.days.every((each) => each.projected_balance === "1000.00" && each.projected_tier === "light_green"),
    ).toBe(true);
    expect(horizonEnd("2027-03-31")).toBe("2028-02-29");
  });

  it("sol51_the_owners_november_runs_into_a_red_december_without_a_salary", () => {
    const year = ahead(settings("6150", "2026-11-01"), ownersSums(), ownersBills(), "2026-11-10");

    expect(at(year, "2026-11-22")).toEqual(["6150.00", "green"]);
    expect(at(year, "2026-11-23")).toEqual(["-675.00", "red"]);
    expect(at(year, "2026-11-28")).toEqual(["-2916.00", "red"]);
    expect(at(year, "2026-11-30")).toEqual(["491.00", "yellow"]);
    expect(at(year, "2026-12-22")).toEqual(["491.00", "yellow"]);
    expect(at(year, "2026-12-23")).toEqual(["-4409.00", "red"]);
    expect(at(year, "2026-12-31")).toEqual(["-7577.00", "red"]);
  });

  it("sol51_every_forecast_day_equals_its_month_views_day", () => {
    type Scenario = () => [Settings, DaySum[], MonthBill[], Payment[], string];
    const carried: Scenario = () => [
      settings("1200", "2026-10-01"),
      [sum("2026-10-25", "bill", "90"), sum("2026-12-05", "income", "3000")],
      [bill(1, "Aluguel", "1800", 10), bill(2, "Luz", "100", 25)],
      [payment(2, 9, "90", "2026-10-25")],
      "2026-11-20",
    ];
    const owners: Scenario = () => [settings("6150", "2026-11-01"), ownersSums(), ownersBills(), [], "2026-11-10"];
    const later: Scenario = () => [
      settings("800", "2027-01-15"),
      [sum("2027-02-03", "bill", "450"), sum("2027-02-05", "income", "3000"), sum("2027-03-10", "daily", "200")],
      [bill(1, "Internet", "450", 3), bill(2, "Aluguel", "1800", 20)],
      [payment(1, 9, "450", "2026-12-03"), payment(1, 10, "450", "2027-02-03")],
      "2026-11-10",
    ];
    const cards: Scenario = () => [
      settings("1000", "2026-10-01"),
      [
        spend("2026-10-20", 1, "40"),
        spend("2026-11-02", 1, "50"),
        spend("2026-11-15", 1, "30"),
        sum("2026-11-10", "bill", "52"),
      ],
      [card(1, "Porto", 3, 10), bill(2, "Luz", "100", 25)],
      [payment(1, 9, "52", "2026-11-10")],
      "2026-11-20",
    ];
    for (const scenario of [owners, carried, later, cards]) {
      for (const estimating of [false, true]) {
        const declared = (base: Settings): Settings => (estimating ? estimate(base, "50") : base);
        const [opening, sums, bills, payments, today] = scenario();
        const from = latest(today, opening.opening_date);
        const year = forecast({ settings: declared(opening), sums, bills, billMonths: [], payments, today });
        let checked = 0;
        for (let month = firstOf(today); month <= horizonEnd(today); month = addMonths(month, 1)) {
          const [again, monthSums, monthBills, monthPayments] = scenario();
          const monthDays = withBills(
            month.slice(0, 7),
            declared(again),
            monthSums,
            monthBills,
            monthPayments,
            today,
          ).days;
          for (const each of monthDays.filter((viewDay) => viewDay.date >= from)) {
            expect(at(year, each.date), `${today} ${estimating} ${each.date}`).toEqual([
              each.projected_balance,
              each.projected_tier,
            ]);
            checked += 1;
          }
        }
        expect(checked, `${today} ${estimating}`).toBe(year.days.length);
      }
    }
  });

  it("sol51_an_unpaid_past_month_leaves_the_forecast_and_the_next_ones_land_on_their_due_day", () => {
    const year = ahead(settings("1200", "2026-10-01"), [], [bill(1, "Aluguel", "1800", 10)], "2026-11-20");

    expect(at(year, "2026-11-20")).toEqual(["1200.00", "light_green"]);
    expect(at(year, "2026-12-09")[0]).toBe("1200.00");
    expect(at(year, "2026-12-10")[0]).toBe("-600.00");
  });

  it("sol51_a_later_opening_date_starts_the_horizon_and_one_past_it_leaves_none", () => {
    const later = ahead(settings("500", "2027-01-15"), [], [], "2026-11-10");
    const beyond = ahead(settings("500", "2028-01-01"), [], [], "2026-11-10");

    expect(later.days[0]?.date).toBe("2027-01-15");
    expect(later.days[0]?.projected_balance).toBe("500.00");
    expect(beyond.days).toEqual([]);
  });
});

const T = "2026-11-28";

const e1 = (): Settings => estimate(settings("1000", "2026-10-01"), "50");

const mixed = (): DaySum[] => [
  sum(T, "daily", "10"),
  sum("2026-11-30", "daily", "20"),
  sum("2026-12-05", "income", "3000"),
  sum("2026-12-07", "bill", "100"),
  sum("2026-12-09", "daily", "70"),
  resgate("2026-12-08", "50"),
];

describe("months domain: Diário previsto (SOL-164)", () => {
  it("e1_every_day_after_today_takes_the_estimate_across_the_month_boundary", () => {
    const november = view("2026-11", e1(), [], T);
    const december = view("2026-12", e1(), [], T);

    const today = dayOf(november, T);
    expect([today.balance, today.tier, today.previsto]).toEqual(["1000.00", "light_green", "0.00"]);
    expect(projected(november, T)).toEqual(["1000.00", "light_green"]);
    expect(dayOf(november, "2026-11-27").previsto).toBe("0.00");
    expect(dayOf(november, "2026-11-29").previsto).toBe("50.00");
    expect(projected(november, "2026-11-29")).toEqual(["950.00", "yellow"]);
    expect(projected(november, "2026-11-30")[0]).toBe("900.00");
    expect([november.projected_balance, november.projected_tier, november.balance_today]).toEqual([
      "900.00",
      "yellow",
      "1000.00",
    ]);
    expect(projected(december, "2026-12-01")).toEqual(["850.00", "yellow"]);
    expect(projected(december, "2026-12-20")).toEqual(["-100.00", "light_red"]);
    expect(projected(december, "2026-12-28")).toEqual(["-500.00", "light_red"]);
    expect(projected(december, "2026-12-29")).toEqual(["-550.00", "red"]);
    expect(projected(december, "2026-12-31")).toEqual(["-650.00", "red"]);
    expect([december.projected_balance, december.projected_tier]).toEqual(["-650.00", "red"]);
    expect(december.days.every((each) => each.balance === "1000.00" && each.tier === "light_green")).toBe(true);
  });

  it("e1_the_forecast_ends_337_previstos_down_like_its_last_month", () => {
    const year = ahead(e1(), [], [], T);
    const october = view("2027-10", e1(), [], T);

    expect(year.days[0]?.date).toBe(T);
    expect(at(year, T)).toEqual(["1000.00", "light_green"]);
    expect(year.days.at(-1)?.date).toBe("2027-10-31");
    expect(at(year, "2027-10-31")).toEqual(["-15850.00", "red"]);
    expect([october.projected_balance, october.projected_tier]).toEqual(["-15850.00", "red"]);
  });

  it("e2_r9_off_keeps_the_value_and_reads_exactly_the_d16_numbers", () => {
    const off: Settings = { ...estimate(settings("6150", "2026-11-01"), "50"), daily_estimate_on: false };
    const year = ahead(off, ownersSums(), ownersBills(), "2026-11-10");

    expect(at(year, "2026-11-22")).toEqual(["6150.00", "green"]);
    expect(at(year, "2026-11-23")).toEqual(["-675.00", "red"]);
    expect(at(year, "2026-11-28")).toEqual(["-2916.00", "red"]);
    expect(at(year, "2026-11-30")).toEqual(["491.00", "yellow"]);
    expect(at(year, "2026-12-22")).toEqual(["491.00", "yellow"]);
    expect(at(year, "2026-12-23")).toEqual(["-4409.00", "red"]);
    expect(at(year, "2026-12-31")).toEqual(["-7577.00", "red"]);
    const december = withBills("2026-12", off, ownersSums(), ownersBills(), [], "2026-11-10");
    expect(december.projected_balance).toBe("-7577.00");
    expect(december.days.every((each) => each.previsto === "0.00")).toBe(true);

    const kept: Settings = { ...e1(), daily_estimate_on: false };
    expect(view("2026-12", kept, [], T).projected_balance).toBe("1000.00");
    const again: Settings = { ...kept, daily_estimate_on: true };
    expect(again.daily_estimate).toBe("50");
    expect(view("2026-12", again, [], T)).toEqual(view("2026-12", e1(), [], T));
  });

  it("e3_today_takes_no_previsto_on_top_of_what_was_typed", () => {
    const november = view("2026-11", e1(), [sum(T, "daily", "10")], T);

    const today = dayOf(november, T);
    expect([today.balance, today.projected_balance, today.previsto]).toEqual(["990.00", "990.00", "0.00"]);
    expect(projected(november, "2026-11-29")[0]).toBe("940.00");
  });

  it("e4_e5_typed_cash_diario_fills_the_days_cap_and_never_goes_below_zero", () => {
    const below = dayOf(view("2026-11", e1(), [sum("2026-11-30", "daily", "20")], T), "2026-11-30");
    const above = dayOf(view("2026-11", e1(), [sum("2026-11-30", "daily", "80")], T), "2026-11-30");

    expect([below.balance, below.previsto, below.projected_balance]).toEqual(["980.00", "30.00", "900.00"]);
    expect([above.balance, above.previsto, above.projected_balance]).toEqual(["920.00", "0.00", "870.00"]);
  });

  it("e6_a_card_spend_fills_no_cap_and_lands_once_in_its_fatura", () => {
    const bills = () => [card(1, "Porto", 5, 15)];
    const sums = () => [spend("2026-11-30", 1, "80")];
    const november = withBills("2026-11", e1(), sums(), bills(), [], T);
    const december = withBills("2026-12", e1(), sums(), bills(), [], T);

    const spent = dayOf(november, "2026-11-30");
    expect([spent.daily, spent.previsto, spent.projected_balance]).toEqual(["0.00", "50.00", "900.00"]);
    expect(projected(december, "2026-12-14")[0]).toBe("200.00");
    expect(projected(december, "2026-12-15")).toEqual(["70.00", "yellow"]);
  });

  it("e7_e8_saidas_and_income_move_the_balance_not_the_previsto", () => {
    const november = view("2026-11", e1(), [sum("2026-11-29", "bill", "30")], T);
    const december = view("2026-12", e1(), [sum("2026-12-05", "income", "3000")], T);

    const saida = dayOf(november, "2026-11-29");
    expect([saida.previsto, saida.projected_balance]).toEqual(["50.00", "920.00"]);
    const salary = dayOf(december, "2026-12-05");
    expect([salary.balance, salary.previsto]).toEqual(["4000.00", "50.00"]);
    expect(projected(december, "2026-12-05")).toEqual(["3650.00", "green"]);
  });

  it("e9_an_unpaid_conta_lands_on_top_of_the_previstos", () => {
    const aluguel: MonthBill = { ...since(1, "Aluguel", 10, "2026-12-01"), amount: "1800" };
    const december = withBills("2026-12", e1(), [], [aluguel], [], T);

    expect(projected(december, "2026-12-09")).toEqual(["450.00", "yellow"]);
    expect(projected(december, "2026-12-10")).toEqual(["-1400.00", "red"]);
  });

  it("e10_a_negative_opening_takes_the_same_previstos", () => {
    const negative = estimate(settings("-300", "2026-10-01"), "50");
    const november = view("2026-11", negative, [], T);
    const december = view("2026-12", negative, [], T);

    expect(projected(november, T)).toEqual(["-300.00", "light_red"]);
    expect(projected(december, "2026-12-02")).toEqual(["-500.00", "light_red"]);
    expect(projected(december, "2026-12-03")).toEqual(["-550.00", "red"]);
  });

  it("e11_today_on_the_last_day_leaves_its_month_without_estimate", () => {
    const november = view("2026-11", e1(), [], "2026-11-30");
    const december = view("2026-12", e1(), [], "2026-11-30");

    expect([november.projected_balance, november.projected_tier]).toEqual(["1000.00", "light_green"]);
    expect(projected(december, "2026-12-01")[0]).toBe("950.00");
  });

  it("e12_the_previstos_run_into_the_next_year", () => {
    const december = view("2026-12", e1(), [], "2026-12-30");
    const january = view("2027-01", e1(), [], "2026-12-30");

    expect(projected(december, "2026-12-31")[0]).toBe("950.00");
    expect(december.projected_balance).toBe("950.00");
    expect(projected(january, "2027-01-01")[0]).toBe("900.00");
    expect([january.projected_balance, january.projected_tier]).toEqual(["-600.00", "red"]);
  });

  it("e13_a_leap_february_takes_29_previstos_and_a_common_one_28", () => {
    const leap = estimate(settings("1000", "2028-01-01"), "10");
    const leapFebruary = view("2028-02", leap, [], "2028-02-27");
    const leapMarch = view("2028-03", leap, [], "2028-02-27");

    expect(projected(leapFebruary, "2028-02-28")[0]).toBe("990.00");
    expect(projected(leapFebruary, "2028-02-29")[0]).toBe("980.00");
    expect(leapFebruary.projected_balance).toBe("980.00");
    expect(projected(leapMarch, "2028-03-01")[0]).toBe("970.00");

    const common = estimate(settings("1000", "2027-01-01"), "10");
    const february = view("2027-02", common, [], "2027-02-27");
    const march = view("2027-03", common, [], "2027-02-27");

    expect(projected(february, "2027-02-28")[0]).toBe("990.00");
    expect(february.projected_balance).toBe("990.00");
    expect(projected(march, "2027-03-01")[0]).toBe("980.00");
  });

  it("e14_a_future_opening_date_takes_previstos_from_itself_on", () => {
    const later = estimate(settings("1000", "2026-12-15"), "50");
    const december = view("2026-12", later, [], T);
    const year = ahead(later, [], [], T);

    expect(
      december.days.slice(0, 14).every((each) => each.projected_balance === "1000.00" && each.previsto === "0.00"),
    ).toBe(true);
    expect(projected(december, "2026-12-15")[0]).toBe("950.00");
    expect(projected(december, "2026-12-31")).toEqual(["150.00", "yellow"]);
    expect([year.days[0]?.date, year.days[0]?.projected_balance]).toEqual(["2026-12-15", "950.00"]);
  });

  it("e15_a_past_month_reads_the_same_on_and_off", () => {
    const sums = () => [sum("2026-10-05", "daily", "20")];

    expect(view("2026-10", e1(), sums(), T)).toEqual(view("2026-10", settings("1000", "2026-10-01"), sums(), T));
  });

  it("r4_r6_real_balances_totals_and_savings_never_take_the_estimate", () => {
    for (const month of ["2026-11", "2026-12"]) {
      const on = view(month, e1(), mixed(), T);
      const off = view(month, settings("1000", "2026-10-01"), mixed(), T);

      expect(on.totals, month).toEqual(off.totals);
      expect(on.savings, month).toEqual(off.savings);
      expect([on.balance_today, on.balance_today_tier], month).toEqual([off.balance_today, off.balance_today_tier]);
      expect(on.bills_of_month, month).toEqual(off.bills_of_month);
      const real = (each: MonthView) =>
        each.days.map((one) => [one.date, one.income, one.withdrawn, one.bills, one.daily, one.balance, one.tier]);
      expect(real(on), month).toEqual(real(off));
    }
  });

  it("r8_each_day_moves_by_its_entries_and_its_previsto", () => {
    const december = view("2026-12", e1(), mixed(), T);

    december.days.slice(1).forEach((today, index) => {
      const before = day(december, index);
      const expected = new Money(before.projected_balance)
        .plus(today.income)
        .plus(today.withdrawn)
        .minus(today.bills)
        .minus(today.daily)
        .minus(today.previsto);
      expect(today.projected_balance, today.date).toBe(expected.toFixed(2));
    });
    expect(dayOf(december, "2026-12-09").previsto).toBe("0.00");
    expect(dayOf(december, "2026-12-10").previsto).toBe("50.00");
  });
});

/** `months/domain.rs` auto-pay fixtures. */
const fixed = (amount: string, dueDay: number): MonthBill => bill(0, "Aluguel", amount, dueDay);

const auto = (owing: MonthBill, after: string, today: string): string[] =>
  autoPaid(owing, billMonths([]), after, "2026-01-01", today);

describe("months domain: auto-pay (D55)", () => {
  it("d56_auto_pay_never_pays_a_skipped_month", () => {
    const overrides = billMonths([skipped(0, "2026-10-01")]);
    expect(autoPaid(fixed("1500", 10), overrides, "2026-09-20", "2026-01-01", "2026-11-25")).toEqual(["2026-11-10"]);
  });

  it("d55_a_fixed_conta_pays_on_each_due_day_after_the_watermark", () => {
    const on = (dueDay: number) => auto(fixed("1500", dueDay), "2026-09-20", "2026-11-25");
    expect(on(10)).toEqual(["2026-10-10", "2026-11-10"]);
    expect(on(20)).toEqual(["2026-10-20", "2026-11-20"]);
    expect(on(25)).toEqual(["2026-09-25", "2026-10-25", "2026-11-25"]);
    expect(on(26)).toEqual(["2026-09-26", "2026-10-26"]);
  });

  it("d55_a_card_never_pays_itself_as_a_conta", () => {
    expect(auto(card(0, "Nubank", 3, 10), "2026-09-20", "2026-11-25")).toEqual([]);
  });

  it("d55_auto_pay_keeps_the_owed_gates", () => {
    const rent = fixed("1500", 10);
    expect(autoPaid(rent, billMonths([]), "2026-08-01", "2026-10-01", "2026-11-25")).toEqual([
      "2026-10-10",
      "2026-11-10",
    ]);
    expect(auto({ ...rent, active_since: "2026-10-11" }, "2026-08-01", "2026-11-25")).toEqual(["2026-11-10"]);
    expect(auto({ ...rent, last_month: "2026-09-01" }, "2026-08-01", "2026-11-25")).toEqual([
      "2026-08-10",
      "2026-09-10",
    ]);
    expect(auto({ ...rent, last_month: "2027-01-01", installments: 3 }, "2026-08-01", "2026-11-25")).toEqual([
      "2026-11-10",
    ]);
    const february = { ...rent, due_day: 31 };
    expect(auto(february, "2027-02-01", "2027-03-01")).toEqual(["2027-02-28"]);
    expect(auto(february, "2028-02-01", "2028-03-01")).toEqual(["2028-02-29"]);
  });

  it("sol197_next_due_is_the_first_owed_due_after_today_with_that_months_amount", () => {
    const rent = fixed("1500", 31);
    const next = (owing: MonthBill, overrides: BillMonth[] = []) =>
      nextDue(owing, billMonths(overrides), [], "2026-01-01", "2027-01-31");

    expect(next(rent)).toEqual({ date: "2027-02-28", amount: "1500.00" });
    expect(next(rent, [skipped(0, "2027-02-01"), adjusted(0, "2027-03-01", "900")])).toEqual({
      date: "2027-03-31",
      amount: "900.00",
    });
    expect(next({ ...rent, active_since: "2028-03-01" })).toBeNull();
    expect(next({ ...rent, due_day: 10, active_since: "2027-05-01" })).toEqual({
      date: "2027-05-10",
      amount: "1500.00",
    });
    expect(next({ ...rent, last_month: "2027-04-01", installments: 2 })).toEqual({
      date: "2027-03-31",
      amount: "1500.00",
    });
    expect(next({ ...rent, last_month: "2027-01-01" })).toBeNull();
    expect(next(card(0, "Nubank", 3, 10))).toBeNull();
  });

  it("sol290_next_due_skips_a_paid_month_and_shows_a_scheduled_payment_on_its_date", () => {
    const rent = fixed("1500", 28);
    const next = (payments: Payment[], owing: MonthBill = rent) =>
      nextDue(owing, billMonths([]), payments, "2026-01-01", "2027-01-31");
    const early = payment(0, 1, "1400.00", "2027-01-30", "2027-02-01");

    expect(next([early])).toEqual({ date: "2027-03-28", amount: "1500.00" });
    expect(next([payment(1, 1, "9.00", "2027-02-05")])).toEqual({ date: "2027-02-28", amount: "1500.00" });
    const later = payment(0, 2, "1300.00", "2027-02-20", "2027-01-01");
    const sooner = payment(0, 3, "1200.00", "2027-02-04", "2026-12-01");
    expect(next([later, sooner])).toEqual({ date: "2027-02-04", amount: "1200.00" });
    expect(next([payment(0, 2, "1300.00", "2027-03-02", "2027-01-01")])).toEqual({
      date: "2027-02-28",
      amount: "1500.00",
    });
    expect(next([later], { ...rent, last_month: "2027-01-01" })).toEqual({ date: "2027-02-20", amount: "1300.00" });
  });

  it("d55_the_watermark_day_itself_is_never_paid_again", () => {
    const rent = fixed("1500", 10);
    expect(auto(rent, "2026-10-10", "2026-11-25")).toEqual(["2026-11-10"]);
    expect(auto(rent, "2026-11-10", "2026-11-25")).toEqual([]);
  });
});
