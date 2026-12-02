import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import type { Category } from "../../../categories/schemas.ts";
import {
  check,
  checkKind,
  checkRepeatable,
  faturaDue,
  installmentAmounts,
  monthEnd,
  parseMonth,
  period,
} from "../../domain.ts";
import { type CreateTransaction, createTransactionBody, type Transaction } from "../../schemas.ts";

const entry = (amount: string, note: string | null = null): CreateTransaction => ({
  date: "2026-11-05",
  amount,
  kind: "daily",
  category_id: "00000000-0000-0000-0000-000000000000",
  note,
});

const market: Category = {
  id: "00000000-0000-0000-0000-000000000000",
  name: "Mercado",
  kind: "daily",
  icon: "shopping-cart",
  color: "cat-1",
  parent_id: null,
  is_savings: false,
  is_card_group: false,
  target: null,
  deadline: null,
};

const saved = (kind: Transaction["kind"]): Transaction => ({
  id: "00000000-0000-0000-0000-000000000000",
  date: "2026-11-05",
  amount: "10",
  kind,
  category: market,
  note: null,
  recurring_bill_id: null,
  cofrinho_id: null,
  series: null,
  card_id: null,
});

const problemOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.problem;
    throw error;
  }
  throw new Error("no error thrown");
};

const field = (run: () => unknown): unknown => problemOf(run).errors?.[0]?.field;

const slug = (run: () => unknown): string => problemOf(run).type.replace("urn:soldi:error:", "");

/** The first issue zod raises on the create body, as the 422 names it. */
const bodyIssue = (extra: Record<string, unknown>) => {
  const parsed = createTransactionBody.safeParse({ ...entry("10"), ...extra });
  const issue = parsed.error?.issues[0];
  return issue && { field: issue.path[0], message: issue.message };
};

const amounts = (total: string, count: number): string[] =>
  installmentAmounts(total, count).map((amount) => amount.toFixed(2));

describe("transactions domain", () => {
  it("r2_a_repeat_counts_2_to_60_entries", () => {
    expect(bodyIssue({ repeat_months: 2 })).toBeUndefined();
    expect(bodyIssue({ repeat_months: 60 })).toBeUndefined();
    for (const months of [1, 61, 0, -1]) {
      expect(bodyIssue({ repeat_months: months }), String(months)).toEqual({
        field: "repeat_months",
        message: "must be 2 to 60",
      });
    }
  });

  it("r9_installments_truncate_each_to_cents_with_the_remainder_on_the_last", () => {
    const ten = amounts("1000.01", 10);
    expect(ten.slice(0, 9)).toEqual(Array(9).fill("100.00"));
    expect(ten[9]).toBe("100.01");
    const sixty = amounts("10.00", 60);
    expect(sixty.slice(0, 59)).toEqual(Array(59).fill("0.16"));
    expect(sixty[59]).toBe("0.56");
    expect(amounts("100.00", 3)).toEqual(["33.33", "33.33", "33.34"]);
    expect(amounts("1000.00", 12)[11]).toBe("83.37");
    expect(amounts("0.05", 2)).toEqual(["0.02", "0.03"]);
    const sum = installmentAmounts("1000.01", 10).reduce((total, amount) => total.plus(amount));
    expect(sum.toFixed(2)).toBe("1000.01");
  });

  it("r9_installments_are_2_to_60_alone_and_never_leave_a_parcela_at_zero", () => {
    const split = (amount: string, installments: number, repeatMonths?: number): CreateTransaction => ({
      ...entry(amount),
      installments,
      ...(repeatMonths !== undefined && { repeat_months: repeatMonths }),
    });
    expect(() => check(split("1000.01", 10))).not.toThrow();
    expect(() => check(split("10.00", 60))).not.toThrow();
    expect(() => check(split("0.06", 4))).not.toThrow();
    expect(() => check(split("0.02", 2))).not.toThrow();
    for (const installments of [1, 61]) {
      expect(bodyIssue({ installments }), String(installments)).toEqual({
        field: "installments",
        message: "must be 2 to 60",
      });
    }
    for (const input of [split("10", 3, 3), split("0.05", 6), split("0.01", 2)]) {
      expect(
        field(() => check(input)),
        JSON.stringify(input),
      ).toBe("installments");
    }
  });

  it("r3_r4_bill_payments_and_resgates_do_not_repeat_but_members_may_resize", () => {
    expect(() => checkRepeatable(saved("daily"))).not.toThrow();
    const deposit = saved("bill");
    expect(() => checkRepeatable(deposit)).not.toThrow();
    const payment = { ...deposit, recurring_bill_id: "00000000-0000-0000-0000-000000000000" };
    expect(slug(() => checkRepeatable(payment))).toBe("repeat-not-allowed-on-bill-payment");
    const resgate = { ...saved("income"), cofrinho_id: "00000000-0000-0000-0000-000000000000" };
    expect(slug(() => checkRepeatable(resgate))).toBe("repeat-not-allowed-on-cofrinho-withdrawal");
    const series = {
      id: "00000000-0000-0000-0000-000000000000",
      position: 1,
      total: 2,
      last_date: "2026-12-05",
      every: "month" as const,
      open_ended: false,
    };
    expect(() => checkRepeatable({ ...deposit, series })).not.toThrow();
  });

  it("d32_repeat_every_needs_repeat_months_and_parcelas_stay_monthly", () => {
    expect(field(() => check({ ...entry("10"), repeat_every: "week" }))).toBe("repeat_every");
    expect(field(() => check({ ...entry("30"), installments: 3, repeat_every: "week" }))).toBe("repeat_every");
    expect(() => check({ ...entry("30"), installments: 3, repeat_every: "month" })).not.toThrow();
    expect(() => check({ ...entry("10"), repeat_months: 4, repeat_every: "week" })).not.toThrow();
  });

  it("amounts_are_positive_with_at_most_two_places", () => {
    expect(check(entry("10.50"))).toEqual(entry("10.50"));
    expect(() => check(entry("0.01"))).not.toThrow();
    for (const amount of ["10.005", "0", "-1", "10000000000"]) {
      expect(
        field(() => check(entry(amount))),
        amount,
      ).toBe("amount");
    }
  });

  it("notes_are_trimmed_bounded_and_blank_means_none", () => {
    expect(check(entry("1", "  feira ")).note).toBe("feira");
    expect(check(entry("1", "   ")).note).toBeNull();
    expect(() => check(entry("1", "é".repeat(500)))).not.toThrow();
    expect(field(() => check(entry("1", "x".repeat(501))))).toBe("note");
    expect(field(() => check(entry("1", "a\0b")))).toBe("note");
  });

  it("sol30_a_period_is_a_month_a_year_or_all", () => {
    expect(period("2026-02")).toEqual(["2026-02-01", "2026-02-28"]);
    expect(period("2100")).toEqual(["2100-01-01", "2100-12-31"]);
    expect(period("2100-12")).toEqual(["2100-12-01", "2100-12-31"]);
    expect(period("all")).toBeNull();
    for (const text of ["1999", "2101", "1999-12", "2101-01", "+202", "2026-13", "", "All"]) {
      expect(problemOf(() => period(text)).status, text).toBe(400);
    }
  });

  it("the_kind_must_be_the_categorys", () => {
    expect(() => checkKind("daily", market)).not.toThrow();
    expect(field(() => checkKind("bill", market))).toBe("category_id");
  });

  it("a_date_is_from_2000_to_2100_and_a_card_takes_only_a_daily_entry", () => {
    expect(field(() => check({ ...entry("10"), date: "1999-12-31" }))).toBe("date");
    expect(field(() => check({ ...entry("10"), date: "2101-01-01" }))).toBe("date");
    const card = "00000000-0000-0000-0000-000000000001";
    expect(field(() => check({ ...entry("10"), kind: "bill", card_id: card }))).toBe("card_id");
    expect(check({ ...entry("10"), card_id: card }).card_id).toBe(card);
  });

  it("first_installment_needs_installments_and_open_ended_stays_alone", () => {
    expect(field(() => check({ ...entry("10"), first_installment: 2 }))).toBe("first_installment");
    expect(field(() => check({ ...entry("10"), installments: 3, first_installment: 4 }))).toBe("first_installment");
    expect(() => check({ ...entry("10"), installments: 3, first_installment: 3 })).not.toThrow();
    expect(bodyIssue({ installments: 10, first_installment: 0 })).toEqual({
      field: "first_installment",
      message: "must be 1 to installments",
    });
    expect(field(() => check({ ...entry("10"), open_ended: true, repeat_months: 3 }))).toBe("open_ended");
    expect(field(() => check({ ...entry("10"), open_ended: true, kind: "bill" }))).toBe("open_ended");
    expect(() => check({ ...entry("10"), open_ended: true, repeat_every: "week" })).not.toThrow();
  });

  it("a_month_is_yyyy_mm_from_2000_to_2100_and_ends_on_its_last_day", () => {
    expect(parseMonth("2026-11")).toBe("2026-11-01");
    for (const text of ["2026-13", "2026-1", "26-11", "2026/11", "2026-11-01", "abcd-ef", "1999-12", "2101-01"]) {
      expect(
        field(() => parseMonth(text)),
        text,
      ).toBe("month");
    }
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
    expect(monthEnd("2026-02-01")).toBe("2026-02-28");
    expect(monthEnd("2026-12-01")).toBe("2026-12-31");
  });

  it("d28_a_spend_joins_the_fatura_its_closing_day_puts_it_in", () => {
    expect(faturaDue("2026-11-02", 3, 10)).toBe("2026-11-10");
    expect(faturaDue("2026-11-03", 3, 10)).toBe("2026-12-10");
    expect(faturaDue("2026-11-20", 25, 5)).toBe("2026-12-05");
    expect(faturaDue("2026-12-26", 25, 5)).toBe("2027-02-05");
    expect(faturaDue("2027-02-28", 31, 31)).toBe("2027-04-30");
  });
});
