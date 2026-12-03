import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import { Money, percent, type Spending, totals } from "../../../../shared/money/money.ts";
import type { CategoryKind } from "../../../categories/schemas.ts";
import {
  type CategorySum,
  categoryReport,
  countedRange,
  flow,
  type MonthSaving,
  parseYear,
  savingsTarget,
  savingsYear,
  spending,
  yearRange,
  yearReport,
} from "../../domain.ts";
import type { CategoryShare, SavingsMonth, YearGroup, YearReport } from "../../schemas.ts";

/** `Uuid::from_u128(value)`. */
const id = (value: number): string => {
  const hex = value.toString(16).padStart(32, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const sum = (category: number, name: string, kind: CategoryKind, month: string, amount: string): CategorySum => ({
  category_id: id(category),
  name,
  icon: "circle",
  color: "cat-1",
  kind,
  month: `${month}-01`,
  amount,
  parent_id: null,
  group_name: name,
  group_icon: "circle",
  group_color: "cat-1",
  group_kind: kind,
  card_id: null,
  card_name: null,
  savings: false,
  cofrinho: false,
  fatura_payment: false,
});

const child = (
  category: number,
  name: string,
  parent: [number, string],
  month: string,
  amount: string,
): CategorySum => ({
  ...sum(category, name, "daily", month, amount),
  parent_id: id(parent[0]),
  group_name: parent[1],
  group_icon: "gamepad-2",
  group_color: "cat-5",
});

const withCard = (card: number, name: string, row: CategorySum): CategorySum => ({
  ...row,
  card_id: id(card),
  card_name: name,
});

const onCard = (row: CategorySum): CategorySum => withCard(99, "Porto", row);

const deposit = (month: string, amount: string): CategorySum => ({
  ...sum(90, "Economia", "bill", month, amount),
  savings: true,
});

const spent = (expected: Spending) => ({
  income: expected.income.toFixed(2),
  spent: expected.spent.toFixed(2),
  saved: expected.saved.toFixed(2),
});

/** Section 5 of SOL-174: October's card purchase and November's entries. */
const seededMonth = (): CategorySum[] => [
  onCard(child(10, "Lazer", [11, "Lazer"], "2026-10", "450.00")),
  child(20, "Mercado", [21, "Alimentação"], "2026-11", "250.40"),
  child(22, "Padaria", [21, "Alimentação"], "2026-11", "32.50"),
  sum(30, "Salário", "income", "2026-11", "6000.00"),
  { ...child(40, "Viagem", [41, "Economia"], "2026-11", "500.00"), savings: true, cofrinho: true, kind: "bill" },
  { ...sum(50, "Porto", "bill", "2026-11", "450.00"), fatura_payment: true },
  { ...child(60, "Luz", [61, "Casa"], "2026-11", "187.35"), kind: "bill" },
  { ...child(40, "Viagem", [41, "Economia"], "2026-11", "120.00"), savings: true, cofrinho: true, kind: "income" },
  child(70, "Farmácia", [71, "Saúde"], "2026-11", "80.00"),
];

const rows = (shares: CategoryShare[]) =>
  shares.map((share) => [share.name, share.amount, share.pct, share.previous_amount, share.delta_pct]);

const saving = (month: string, income: string, deposited: string, withdrawn: string): MonthSaving => ({
  month: `${month}-01`,
  income,
  deposited,
  withdrawn,
});

const row = (month: SavingsMonth) => [month.month, month.income, month.saved, month.rate_pct];

const topMonths = (report: YearReport) => report.top_months.map((month) => [month.month, month.spent]);

const groups = (yearGroups: YearGroup[]) => yearGroups.map((group) => [group.name, group.amount, group.pct]);

const cards = (report: YearReport) => report.cards.map((card) => [card.name, card.amount]);

const range = (from: string, to: string) => ({ from, to });

describe("reports domain: the month by category", () => {
  it("p5_the_target_is_a_share_of_the_entries_so_far", () => {
    const target = savingsTarget("20.00", "64482.80", "5416.53");
    expect([target.amount, target.remaining]).toEqual(["12896.56", "7480.03"]);
    expect([target.progress_pct, target.done]).toEqual(["42.0", false]);
    const beaten = savingsTarget("10", "1000.00", "150.00");
    expect([beaten.remaining, beaten.progress_pct, beaten.done]).toEqual(["0.00", "150.0", true]);
    const empty = savingsTarget("20", "0", "50.00");
    expect([empty.pct, empty.amount, empty.progress_pct, empty.done]).toEqual(["20.00", "0.00", null, false]);
    expect(savingsTarget("20", "1000.00", "-30.00").progress_pct).toBe("0.0");
    expect(savingsTarget("0.25", "2.00", "0.00").amount).toBe("0.00");
    expect(savingsTarget("0.75", "2.00", "0.00").amount).toBe("0.02");
  });

  it("d54_each_rule_row_is_gastos_guardado_income_or_nothing", () => {
    const bill = () => sum(1, "Luz", "bill", "2026-11", "187.35");
    const daily = () => sum(2, "Mercado", "daily", "2026-11", "250.40");
    const income = () => sum(3, "Salário", "income", "2026-11", "6000");
    const cases: [string, CategorySum, string][] = [
      ["1, 2, 5: conta paid or saída avulsa", bill(), "spent"],
      ["6: diário", daily(), "spent"],
      ["7, 8: card purchase", onCard(daily()), "spent"],
      ["9, 11: fatura payment", { ...bill(), fatura_payment: true }, "ignored"],
      ["9: fatura payment edited to diário", { ...daily(), fatura_payment: true }, "ignored"],
      ["9: fatura payment edited to entrada", { ...income(), fatura_payment: true }, "ignored"],
      ["12: saída under Economia", { ...bill(), savings: true }, "saved"],
      [
        "12: saída under an Economia child",
        { ...child(4, "Reserva", [5, "Economia"], "2026-11", "500"), savings: true, kind: "bill" },
        "saved",
      ],
      ["12: deposit into a cofrinho", { ...bill(), cofrinho: true }, "saved"],
      ["13: resgate", { ...income(), cofrinho: true }, "withdrawn"],
      ["13: entrada under Resgate without a cofrinho", { ...income(), savings: true }, "withdrawn"],
      ["6: diário under Economia", { ...daily(), savings: true }, "spent"],
      ["14: diário typed ahead in the month", daily(), "spent"],
      ["18: entrada", income(), "income"],
    ];
    for (const [rule, entry, expected] of cases) expect(flow(entry), `row ${rule}`).toBe(expected);
    expect(
      countedRange(2026, "2026-10-01", "2026-11-20"),
      "rows 15, 17: Meu ano reads from the opening date to the end of today's month",
    ).toEqual(range("2026-10-01", "2026-11-30"));
  });

  it("d54_section_4_edge_cases", () => {
    const purchase = onCard(sum(2, "Lazer", "daily", "2026-12", "450"));
    const payment = { ...sum(6, "Porto", "bill", "2027-01", "450"), fatura_payment: true };
    expect(spending([purchase]).spent.toFixed(2)).toBe("450.00");
    expect(spent(spending([payment]))).toEqual({ income: "0.00", spent: "0.00", saved: "0.00" });

    const sameDay = [sum(3, "Salário", "income", "2026-11", "6000"), sum(1, "Luz", "bill", "2026-11", "187.35")];
    expect(spent(spending(sameDay))).toEqual({ income: "6000.00", spent: "187.35", saved: "0.00" });

    const noIncome = [sum(1, "Luz", "bill", "2026-11", "100"), deposit("2026-11", "50")];
    const total = spending(noIncome);
    expect(totals(total).performance).toBe("-150.00");
    expect(percent(total.saved, total.income)).toBeNull();
    expect(percent(total.spent, total.income)).toBeNull();
  });

  it("d54_the_seeded_month_spends_550_25_and_saves_380", () => {
    const seeded = seededMonth();
    const october = seeded.filter((entry) => entry.month === "2026-10-01");
    const november = seeded.filter((entry) => entry.month !== "2026-10-01");

    expect(spent(spending(november))).toEqual({ income: "6000.00", spent: "550.25", saved: "380.00" });
    expect(spending(october).spent.toFixed(2)).toBe("450.00");
  });

  it("d54_more_resgates_than_deposits_save_a_negative_amount", () => {
    const entries = [
      { ...sum(1, "Viagem", "bill", "2026-11", "100"), cofrinho: true },
      { ...sum(1, "Viagem", "income", "2026-11", "150"), cofrinho: true },
    ];

    expect(spending(entries).saved.toFixed(2)).toBe("-50.00");
  });

  it("d54_para_onde_vai_shows_gastos_by_group_and_guardado_apart", () => {
    const report = categoryReport("2026-11-01", seededMonth());

    expect([report.spent_total, report.saved, report.income_total]).toEqual(["550.25", "380.00", "6000.00"]);
    expect(report.groups.map((group) => [group.name, group.amount, group.pct])).toEqual([
      ["Alimentação", "282.90", "51.4"],
      ["Casa", "187.35", "34.0"],
      ["Saúde", "80.00", "14.5"],
      ["Salário", "6000.00", "100.0"],
    ]);
    expect(report.income).toHaveLength(1);
  });

  it("d54_cash_and_card_rows_of_one_category_make_one_share", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Mercado", "daily", "2026-11", "100"),
      onCard(sum(1, "Mercado", "daily", "2026-11", "50")),
      sum(1, "Mercado", "daily", "2026-10", "60"),
      onCard(sum(1, "Mercado", "daily", "2026-10", "40")),
    ]);

    expect(rows(report.spending)).toEqual([["Mercado", "150.00", "100.0", "100.00", "50.0"]]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]?.previous_amount).toBe("100.00");
  });

  it("rule_1_shares_of_the_outflow_and_the_delta_against_last_month", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Mercado", "daily", "2026-11", "900"),
      sum(2, "Comida fora", "daily", "2026-11", "300"),
      sum(3, "Aluguel", "bill", "2026-11", "2259.56"),
      sum(1, "Mercado", "daily", "2026-10", "760"),
    ]);

    expect([report.month, report.spent_total, report.income_total]).toEqual(["2026-11", "3459.56", "0.00"]);
    expect(report.income).toEqual([]);
    expect(rows(report.spending)).toEqual([
      ["Aluguel", "2259.56", "65.3", "0.00", null],
      ["Mercado", "900.00", "26.0", "760.00", "18.4"],
      ["Comida fora", "300.00", "8.7", "0.00", null],
    ]);
    expect([report.spending[0]?.category_id, report.spending[0]?.kind]).toEqual([id(3), "bill"]);
  });

  it("rule_2_income_is_its_own_group_and_never_the_base_of_outflow", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Mercado", "daily", "2026-11", "900"),
      sum(4, "Extra", "income", "2026-11", "1000"),
      sum(5, "Salário", "income", "2026-11", "5000"),
    ]);

    expect([report.income_total, report.spent_total]).toEqual(["6000.00", "900.00"]);
    expect(rows(report.income)).toEqual([
      ["Salário", "5000.00", "83.3", "0.00", null],
      ["Extra", "1000.00", "16.7", "0.00", null],
    ]);
    expect(report.spending[0]?.pct).toBe("100.0");
  });

  it("rule_3_delta_has_one_decimal_and_is_null_without_a_previous_month", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Mercado", "daily", "2026-11", "760"),
      sum(1, "Mercado", "daily", "2026-10", "900"),
      sum(2, "Luz", "bill", "2026-11", "100"),
      sum(2, "Luz", "bill", "2026-10", "100"),
    ]);

    expect(report.spending.map((share) => share.delta_pct)).toEqual(["-15.6", "0.0"]);
    expect(percent(new Money("5"), new Money("0"))).toBeNull();
  });

  it("subcategories_roll_into_their_parents_group", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Casa", "daily", "2026-11", "100"),
      child(2, "Luz", [1, "Casa"], "2026-11", "60"),
      child(3, "Água", [1, "Casa"], "2026-11", "40"),
      sum(4, "Mercado", "daily", "2026-11", "250"),
      child(10, "Cinema", [9, "Lazer"], "2026-11", "50"),
      sum(5, "Salário", "income", "2026-11", "1000"),
      child(2, "Luz", [1, "Casa"], "2026-10", "50"),
      child(6, "Gás", [1, "Casa"], "2026-10", "25"),
    ]);

    expect(report.spent_total).toBe("500.00");
    expect(rows(report.spending)).toEqual([
      ["Mercado", "250.00", "50.0", "0.00", null],
      ["Casa", "100.00", "20.0", "0.00", null],
      ["Luz", "60.00", "12.0", "50.00", "20.0"],
      ["Cinema", "50.00", "10.0", "0.00", null],
      ["Água", "40.00", "8.0", "0.00", null],
    ]);
    expect([report.spending[2]?.parent_id, report.spending[1]?.parent_id]).toEqual([id(1), null]);
    expect(
      report.groups.map((group) => [
        group.name,
        group.amount,
        group.pct,
        group.previous_amount,
        group.delta_pct,
        group.children,
      ]),
    ).toEqual([
      ["Mercado", "250.00", "50.0", "0.00", null, []],
      ["Casa", "200.00", "40.0", "75.00", "166.7", [id(2), id(3)]],
      ["Lazer", "50.00", "10.0", "0.00", null, [id(10)]],
      ["Salário", "1000.00", "100.0", "0.00", null, []],
    ]);
    const lazer = report.groups[2];
    expect([lazer?.category_id, lazer?.icon, lazer?.color, lazer?.kind]).toEqual([
      id(9),
      "gamepad-2",
      "cat-5",
      "daily",
    ]);
    expect(report.groups[3]?.kind).toBe("income");
  });

  it("a_category_share_of_nothing_reads_zero_like_every_other_percentage", () => {
    const report = categoryReport("2026-11-01", [sum(1, "Mercado", "daily", "2026-11", "0")]);

    expect([report.spending[0]?.pct, report.groups[0]?.pct]).toEqual(["0.0", "0.0"]);
  });

  it("categories_tied_on_amount_and_name_go_by_id", () => {
    const report = categoryReport("2026-11-01", [
      child(5, "Mercado", [6, "Casa"], "2026-11", "30.00"),
      child(3, "Mercado", [4, "Alimentação"], "2026-11", "30.00"),
    ]);

    expect(report.spending.map((share) => share.category_id)).toEqual([id(3), id(5)]);
  });

  it("sol233_categories_tied_on_amount_sort_by_name_the_portuguese_way", () => {
    const report = categoryReport("2026-11-01", [
      sum(1, "Zebra", "daily", "2026-11", "30.00"),
      sum(2, "Água", "daily", "2026-11", "30.00"),
    ]);

    expect(report.spending.map((share) => share.name)).toEqual(["Água", "Zebra"]);
    expect(report.groups.map((group) => group.name)).toEqual(["Água", "Zebra"]);
  });
});

describe("reports domain: the savings year", () => {
  it("a_year_is_four_digits_from_2000_to_2100", () => {
    expect([parseYear("2026"), parseYear("2000"), parseYear("2100")]).toEqual([2026, 2000, 2100]);
    for (const bad of ["1999", "2101", "abc", "", "+202", "20260", "202a"]) {
      expect(() => parseYear(bad), bad).toThrow(AppError);
    }
  });

  it("the_year_runs_from_the_opening_date_to_december_up_to_todays_year", () => {
    const today = "2026-11-11";
    expect(yearRange(2025, "2024-06-10", today)).toEqual(range("2025-01-01", "2025-12-31"));
    expect(yearRange(2026, "2026-03-15", today)).toEqual(range("2026-03-15", "2026-12-31"));
    expect(yearRange(2028, "2020-01-01", "2028-02-10")).toEqual(range("2028-01-01", "2028-12-31"));
    expect(yearRange(2023, "2024-06-10", today)).toBeNull();
    expect(yearRange(2027, "2024-06-10", today)).toBeNull();
  });

  it("missing_months_read_zero_newest_first_with_totals_over_the_listed_months", () => {
    const year = savingsYear(2026, range("2026-03-15", "2026-06-30"), "2026-06-30", [
      saving("2026-03", "1000", "100", "0"),
      saving("2026-05", "5921.20", "610", "0"),
    ]);

    expect(year.year).toBe(2026);
    expect(year.months.map(row)).toEqual([
      ["2026-06", "0.00", "0.00", null],
      ["2026-05", "5921.20", "610.00", "10.3"],
      ["2026-04", "0.00", "0.00", null],
      ["2026-03", "1000.00", "100.00", "10.0"],
    ]);
    expect([year.income_total, year.saved_total, year.rate_pct]).toEqual(["6921.20", "710.00", "10.3"]);
  });

  it("a_month_without_income_has_no_rate_and_more_resgates_than_savings_is_negative", () => {
    const year = savingsYear(2025, range("2025-01-01", "2025-02-28"), "2026-11-11", [
      saving("2025-02", "0", "100", "0"),
      saving("2025-01", "1000", "100", "150"),
    ]);

    expect([year.months[0]?.rate_pct, year.months[1]?.rate_pct]).toEqual([null, "-5.0"]);
    expect([year.saved_total, year.rate_pct]).toEqual(["50.00", "5.0"]);
  });

  it("a_month_saved_is_its_deposits_minus_its_resgates", () => {
    const year = savingsYear(2025, range("2025-05-01", "2025-05-31"), "2026-11-11", [
      saving("2025-05", "1000", "100", "300"),
    ]);

    const may = year.months[0];
    expect([may?.deposited, may?.withdrawn, may?.saved, may?.rate_pct]).toEqual([
      "100.00",
      "300.00",
      "-200.00",
      "-20.0",
    ]);
    expect([year.deposited_total, year.withdrawn_total, year.saved_total]).toEqual(["100.00", "300.00", "-200.00"]);
  });

  it("rates_round_half_to_even_with_one_decimal", () => {
    const year = savingsYear(2025, range("2025-01-01", "2025-02-28"), "2026-11-11", [
      saving("2025-02", "100", "0.25", "0"),
      saving("2025-01", "100", "0.35", "0"),
    ]);

    expect([year.months[0]?.rate_pct, year.months[1]?.rate_pct, year.rate_pct]).toEqual(["0.2", "0.4", "0.3"]);
  });

  it("months_after_todays_month_are_a_forecast_of_their_entries_left_out_of_the_totals", () => {
    const year = savingsYear(2026, range("2026-09-15", "2026-12-31"), "2026-11-11", [
      saving("2026-12", "500", "450", "50"),
      saving("2026-11", "1000", "300", "200"),
      saving("2026-09", "1000", "50", "0"),
    ]);

    expect(year.months.map((month) => [...row(month), month.forecast])).toEqual([
      ["2026-12", "500.00", "400.00", "80.0", true],
      ["2026-11", "1000.00", "100.00", "10.0", false],
      ["2026-10", "0.00", "0.00", null, false],
      ["2026-09", "1000.00", "50.00", "5.0", false],
    ]);
    expect([year.income_total, year.saved_total, year.deposited_total, year.withdrawn_total, year.rate_pct]).toEqual([
      "2000.00",
      "150.00",
      "350.00",
      "200.00",
      "7.5",
    ]);
  });

  it("a_past_year_has_no_forecast", () => {
    const year = savingsYear(2025, range("2025-01-01", "2025-12-31"), "2026-01-05", [
      saving("2025-12", "100", "10", "0"),
    ]);

    expect(year.months).toHaveLength(12);
    expect(year.months.every((month) => !month.forecast)).toBe(true);
    expect(year.saved_total).toBe("10.00");
  });

  it("a_year_outside_the_opening_and_today_is_empty", () => {
    const year = savingsYear(2023, null, "2026-11-11", []);

    expect(year).toEqual({
      year: 2023,
      income_total: "0.00",
      deposited_total: "0.00",
      withdrawn_total: "0.00",
      saved_total: "0.00",
      rate_pct: null,
      target: null,
      months: [],
    });
  });
});

describe("reports domain: the year", () => {
  it("the_counted_year_runs_in_whole_months_up_to_todays_month", () => {
    const today = "2026-11-11";
    expect(countedRange(2025, "2024-06-10", today)).toEqual(range("2025-01-01", "2025-12-31"));
    expect(countedRange(2026, "2026-06-15", today)).toEqual(range("2026-06-15", "2026-11-30"));
    expect(countedRange(2024, "2024-02-01", "2024-02-10")).toEqual(range("2024-02-01", "2024-02-29"));
    expect(countedRange(2023, "2024-06-10", today)).toBeNull();
    expect(countedRange(2027, "2024-06-10", today)).toBeNull();
    expect(countedRange(2026, "2026-12-05", today)).toBeNull();
  });

  it("d54_the_seeded_year_spends_1000_25_and_saves_380", () => {
    const report = yearReport(2026, range("2026-10-01", "2026-11-30"), seededMonth());

    expect(report.totals).toEqual({ income: "6000.00", spent: "1000.25", saved: "380.00", performance: "4619.75" });
    expect(topMonths(report)).toEqual([
      ["2026-11", "550.25"],
      ["2026-10", "450.00"],
    ]);
    expect(cards(report)).toEqual([["Porto", "450.00"]]);
    expect(report.card_pct).toBe("45.0");
    expect(groups(report.spending)).toEqual([
      ["Lazer", "450.00", "45.0"],
      ["Alimentação", "282.90", "28.3"],
      ["Casa", "187.35", "18.7"],
      ["Saúde", "80.00", "8.0"],
    ]);
    expect(groups(report.income)).toEqual([["Salário", "6000.00", "100.0"]]);
  });

  it("card_rows_fold_into_their_month_and_ties_go_to_the_older_month", () => {
    const porto = (entry: CategorySum) => withCard(1, "Porto", entry);
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [
      sum(1, "Salário", "income", "2025-01", "1000"),
      sum(2, "Aluguel", "bill", "2025-01", "400"),
      sum(3, "Mercado", "daily", "2025-01", "50"),
      porto(sum(3, "Mercado", "daily", "2025-01", "30")),
      sum(2, "Aluguel", "bill", "2025-03", "200"),
      porto(sum(3, "Mercado", "daily", "2025-03", "280")),
      sum(2, "Aluguel", "bill", "2025-05", "100"),
      sum(2, "Aluguel", "bill", "2025-07", "480"),
      deposit("2025-09", "900"),
    ]);

    expect(topMonths(report)).toEqual([
      ["2025-01", "480.00"],
      ["2025-03", "480.00"],
      ["2025-07", "480.00"],
    ]);
    expect([report.first_month, report.last_month]).toEqual(["2025-01", "2025-12"]);
  });

  it("spending_and_income_keep_five_groups_with_shares_of_the_whole", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [
      sum(1, "Casa", "bill", "2025-01", "100"),
      sum(2, "Lazer", "daily", "2025-01", "100"),
      sum(3, "Alimentação", "daily", "2025-01", "250"),
      sum(4, "Saúde", "bill", "2025-01", "50"),
      sum(5, "Veículo", "bill", "2025-01", "150"),
      sum(6, "Gasto", "daily", "2025-01", "30"),
      sum(7, "Pets", "bill", "2025-01", "20"),
      sum(8, "Salário", "income", "2025-01", "797"),
      sum(9, "Extra", "income", "2025-01", "3"),
    ]);

    expect(groups(report.spending)).toEqual([
      ["Alimentação", "250.00", "35.7"],
      ["Veículo", "150.00", "21.4"],
      ["Casa", "100.00", "14.3"],
      ["Lazer", "100.00", "14.3"],
      ["Saúde", "50.00", "7.1"],
    ]);
    expect(groups(report.income)).toEqual([
      ["Salário", "797.00", "99.6"],
      ["Extra", "3.00", "0.4"],
    ]);
  });

  it("group_shares_round_half_to_even", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [
      sum(1, "Casa", "bill", "2025-01", "397"),
      sum(2, "Lazer", "bill", "2025-01", "3"),
    ]);

    expect(groups(report.spending)).toEqual([
      ["Casa", "397.00", "99.2"],
      ["Lazer", "3.00", "0.8"],
    ]);
  });

  it("deposits_are_saving_not_spending_and_the_totals_read_like_a_month", () => {
    const porto = (entry: CategorySum) => withCard(1, "Porto", entry);
    const itau = (entry: CategorySum) => withCard(2, "Itaú", entry);
    const mercado = (month: string, amount: string) => sum(3, "Mercado", "daily", month, amount);
    const report = yearReport(2025, range("2025-03-15", "2025-12-31"), [
      sum(1, "Salário", "income", "2025-03", "2300"),
      { ...sum(4, "Resgate", "income", "2025-03", "50"), cofrinho: true },
      deposit("2025-03", "200"),
      sum(2, "Aluguel", "bill", "2025-03", "800"),
      sum(3, "Mercado", "daily", "2025-03", "50"),
      porto(mercado("2025-03", "120")),
      itau(mercado("2025-04", "120")),
      porto(mercado("2025-04", "30")),
      deposit("2025-06", "500"),
    ]);

    expect(report.totals).toEqual({ income: "2300.00", spent: "1120.00", saved: "650.00", performance: "530.00" });
    expect(topMonths(report)).toEqual([
      ["2025-03", "970.00"],
      ["2025-04", "150.00"],
    ]);
    expect([report.card_spent, report.card_pct]).toEqual(["270.00", "24.1"]);
    expect(cards(report)).toEqual([
      ["Porto", "150.00"],
      ["Itaú", "120.00"],
    ]);
    expect(report.first_month).toBe("2025-03");
  });

  it("a_year_with_only_deposits_has_no_card_share_and_no_top_month", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [deposit("2025-02", "300")]);

    expect([report.totals.spent, report.totals.saved]).toEqual(["0.00", "300.00"]);
    expect(report.top_months).toEqual([]);
    expect(report.card_pct).toBeNull();
  });

  it("a_year_without_a_range_is_empty", () => {
    expect(yearReport(2023, null, [])).toEqual({
      year: 2023,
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
  });

  it("ties_go_by_id_and_cards_without_spends_drop", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [
      withCard(2, "Porto", sum(2, "Casa", "daily", "2025-01", "50")),
      withCard(1, "Porto", sum(1, "Casa", "daily", "2025-01", "50")),
      withCard(3, "Itaú", sum(1, "Casa", "daily", "2025-01", "0")),
    ]);

    expect(report.cards.map((card) => card.card_id)).toEqual([id(1), id(2)]);
    expect(report.spending.map((group) => group.category_id)).toEqual([id(1), id(2)]);
  });

  it("a_share_of_nothing_reads_zero_with_one_decimal", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [sum(1, "Salário", "income", "2025-01", "0")]);

    expect(report.income[0]?.pct).toBe("0.0");
  });

  it("a_card_without_a_name_reads_empty", () => {
    const report = yearReport(2025, range("2025-01-01", "2025-12-31"), [
      { ...withCard(1, "Porto", sum(1, "Casa", "daily", "2025-01", "50")), card_name: null },
    ]);

    expect(cards(report)).toEqual([["", "50.00"]]);
  });
});
