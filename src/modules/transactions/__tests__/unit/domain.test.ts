import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import type { Category } from "../../../categories/schemas.ts";
import {
  check,
  checkConvertible,
  checkDayMove,
  checkKind,
  checkMove,
  checkRepeatable,
  checkSeriesConvertible,
  checkSeriesLength,
  editedMonth,
  followingDates,
  growthDates,
  installmentAmounts,
  moved,
  movedDates,
  openDates,
  openUntil,
  period,
  periodStart,
  repeatDates,
  seriesDay,
  yearlyDay,
} from "../../domain.ts";
import { type CreateTransaction, createTransactionBody, type RepeatEvery, type Transaction } from "../../schemas.ts";

const NIL = "00000000-0000-0000-0000-000000000000";

const monthly = { id: NIL, position: 1, total: 2, last_date: "2026-12-05", every: "month" as const, open_ended: false };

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
  bill_month: null,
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
    expect(check(entry("1", "\ufeff")).note).toBe("\ufeff");
    expect(check(entry("1", "\u0085feira\u0085")).note).toBe("feira");
    expect(() => check(entry("1", "é".repeat(500)))).not.toThrow();
    expect(field(() => check(entry("1", "x".repeat(501))))).toBe("note");
    expect(field(() => check(entry("1", "a\0b")))).toBe("note");
  });

  it("sol30_a_period_is_a_month_a_year_or_all", () => {
    expect(period("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(period("2100")).toEqual({ from: "2100-01-01", to: "2100-12-31" });
    expect(period("2100-12")).toEqual({ from: "2100-12-01", to: "2100-12-31" });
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

  it("r8_only_a_standalone_unlinked_bill_entry_becomes_a_bill", () => {
    const entry = saved("bill");
    expect(() => checkConvertible(entry)).not.toThrow();
    for (const other of [
      saved("daily"),
      { ...entry, recurring_bill_id: NIL },
      { ...saved("income"), cofrinho_id: NIL },
      { ...entry, series: monthly },
    ]) {
      expect(slug(() => checkConvertible(other))).toBe("cannot-become-bill");
    }
  });

  it("d44_a_monthly_bill_series_member_converts", () => {
    const member: Transaction = { ...saved("bill"), series: monthly };
    expect(() => checkSeriesConvertible(member)).not.toThrow();
    const step = (every: RepeatEvery): Transaction => ({ ...member, series: { ...monthly, every } });
    for (const other of [
      step("week"),
      step("year"),
      { ...member, kind: "daily" as const },
      { ...member, recurring_bill_id: NIL },
      { ...member, card_id: NIL },
      saved("bill"),
    ]) {
      expect(slug(() => checkSeriesConvertible(other))).toBe("cannot-become-bill");
    }
  });
});

const message = (run: () => unknown): unknown => problemOf(run).errors?.[0]?.message;

describe("series domain", () => {
  it("r1_each_copy_clamps_the_original_day_to_its_own_month", () => {
    expect(repeatDates("2027-01-31", 4, "month")).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(repeatDates("2028-01-31", 2, "month")).toEqual(["2028-02-29"]);
    expect(repeatDates("2026-11-30", 3, "month")).toEqual(["2026-12-30", "2027-01-30"]);
  });

  it("r2_twelve_entries_are_the_original_and_eleven_copies", () => {
    const copies = repeatDates("2026-11-05", 12, "month");
    expect(copies).toHaveLength(11);
    expect([copies[0], copies[10]]).toEqual(["2026-12-05", "2027-10-05"]);
  });

  it("l3_l4_a_series_keeps_the_edited_member_and_2_to_60_entries", () => {
    expect(checkSeriesLength(6, 3)).toBe(6);
    expect(checkSeriesLength(5, 5)).toBe(5);
    expect(checkSeriesLength(2, 1)).toBe(2);
    expect(checkSeriesLength(60, 60)).toBe(60);
    for (const [months, position] of [
      [4, 5],
      [1, 1],
      [61, 3],
      [0, 1],
    ] as const) {
      expect(
        field(() => checkSeriesLength(months, position)),
        `${months} from ${position}`,
      ).toBe("repeat_months");
    }
  });

  it("l1_m3_growth_takes_the_given_day_in_the_months_after_the_last_ones", () => {
    expect(followingDates(31, "2027-04-30", 2)).toEqual(["2027-05-31", "2027-06-30"]);
    expect(followingDates(5, "2027-10-20", 3)).toEqual(["2027-11-05", "2027-12-05", "2028-01-05"]);
    expect(followingDates(10, "2027-10-10", 3)).toEqual(["2027-11-10", "2027-12-10", "2028-01-10"]);
  });

  it("l4_r2_every_date_of_a_series_stays_up_to_2100", () => {
    expect(followingDates(5, "2100-11-05", 1)).toEqual(["2100-12-05"]);
    expect(repeatDates("2100-01-31", 12, "month")).toHaveLength(11);
    expect(field(() => followingDates(5, "2100-08-05", 5))).toBe("date");
    expect(field(() => repeatDates("2100-06-05", 12, "month"))).toBe("date");
  });

  it("m3_growth_day_is_the_last_members_raised_by_the_one_before_when_clamped", () => {
    expect(seriesDay("2029-04-30", "2029-03-31")).toBe(31);
    expect(seriesDay("2026-11-30", "2026-10-30")).toBe(30);
    expect(seriesDay("2027-02-10", "2026-12-05")).toBe(10);
    expect(seriesDay("2027-02-28", "2027-01-31")).toBe(31);
    expect(seriesDay("2027-02-28", "2027-01-20")).toBe(28);
    expect(seriesDay("2027-04-30", undefined)).toBe(30);
    expect(seriesDay("2027-10-10", "2027-09-05")).toBe(10);
  });

  it("m4_a_series_moves_its_day_only_inside_the_edited_members_month", () => {
    expect(() => checkDayMove("2027-03-05", "2027-03-10")).not.toThrow();
    expect(() => checkDayMove("2027-03-05", "2027-03-01")).not.toThrow();
    for (const to of ["2027-04-05", "2028-03-05", "2027-02-28"]) {
      expect(
        field(() => checkDayMove("2027-03-05", to)),
        to,
      ).toBe("date");
    }
  });

  it("m2_m5_each_moved_member_takes_the_day_clamped_to_its_own_month", () => {
    expect(movedDates(["2027-01-10", "2027-02-10", "2027-03-10", "2027-04-10"], 31)).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ]);
    expect(movedDates(["2027-02-28", "2027-03-31"], 27)).toEqual(["2027-02-27", "2027-03-27"]);
    expect(movedDates(["2028-01-31", "2028-02-29"], 30)).toEqual(["2028-01-30", "2028-02-29"]);
    expect(field(() => movedDates(["2027-01-05", "2027-02-05", "2027-02-20"], 10))).toBe("date");
    expect(movedDates([], 10)).toEqual([]);
  });

  it("d32_weekly_and_yearly_dates_by_step", () => {
    const weekly = repeatDates("2026-11-12", 8, "week");
    expect([weekly[0], weekly.at(-1), weekly.length]).toEqual(["2026-11-19", "2026-12-31", 7]);
    expect(repeatDates("2024-02-29", 5, "year")).toEqual(["2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
    expect(repeatDates("2026-01-31", 2, "month")).toEqual(["2026-02-28"]);
    expect(field(() => repeatDates("2099-01-01", 3, "year"))).toBe("date");
    expect(field(() => repeatDates("2100-12-20", 3, "week"))).toBe("date");
  });

  it("d32_daily_dates_step_one_day_at_a_time", () => {
    expect(repeatDates("2026-11-28", 5, "day")).toEqual(["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(field(() => repeatDates("2100-12-29", 5, "day"))).toBe("date");
    expect(growthDates("day", ["2026-11-30", "2026-11-29"], 2)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(growthDates("day", [], 3)).toEqual([]);
    expect(openDates("day", ["2026-11-29"], "2026-12-02")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
    expect(periodStart("day", "2026-11-15")).toBe("2026-11-15");
    expect(() => checkMove("day", "2026-11-15", "2026-11-15")).not.toThrow();
    expect(field(() => checkMove("day", "2026-11-15", "2026-11-16"))).toBe("date");
  });

  it("d32_growth_by_step", () => {
    expect(growthDates("week", ["2026-12-31", "2026-12-24"], 2)).toEqual(["2027-01-07", "2027-01-14"]);
    expect(growthDates("year", ["2027-02-28", "2026-02-28", "2025-02-28", "2024-02-29"], 1)).toEqual(["2028-02-29"]);
    expect(growthDates("year", ["2026-11-12"], 2)).toEqual(["2027-11-12", "2028-11-12"]);
    expect(growthDates("month", ["2026-02-28", "2026-01-31"], 1)).toEqual(["2026-03-31"]);
    expect(growthDates("week", [], 2)).toEqual([]);
    expect(yearlyDay("2027-02-28", ["2026-03-31"])).toBe(28);
  });

  it("d32_moves_stay_in_their_period", () => {
    expect(() => checkMove("week", "2026-11-12", "2026-11-09")).not.toThrow();
    expect(field(() => checkMove("week", "2026-11-12", "2026-11-16"))).toBe("date");
    expect(field(() => checkMove("year", "2026-11-12", "2026-12-01"))).toBe("date");
    expect(() => checkMove("month", "2026-11-12", "2026-11-30")).not.toThrow();
    expect(moved("week", ["2026-11-12", "2026-11-19"], "2026-11-09")).toEqual(["2026-11-09", "2026-11-16"]);
    expect(field(() => moved("week", ["2026-11-12", "2026-11-13"], "2026-11-09"))).toBe("date");
    expect(moved("year", ["2026-03-10", "2027-03-10"], "2026-03-31")).toEqual(["2026-03-31", "2027-03-31"]);
    expect(periodStart("week", "2026-11-15")).toBe("2026-11-09");
    expect(periodStart("year", "2026-11-15")).toBe("2026-11-01");
  });

  it("d32_a_weekly_move_keeps_the_iso_week_and_2100", () => {
    expect(field(() => checkMove("week", "2026-11-15", "2026-11-16"))).toBe("date");
    expect(() => checkMove("week", "2026-11-15", "2026-11-09")).not.toThrow();
    expect(() => checkMove("week", "2027-01-01", "2026-12-28")).not.toThrow();
    expect(field(() => moved("week", ["2100-12-24", "2100-12-31"], "2100-12-26"))).toBe("date");
  });

  it("d32_the_2100_cap_names_no_step", () => {
    for (const capped of [() => repeatDates("2100-12-20", 3, "week"), () => followingDates(5, "2100-08-05", 5)]) {
      expect(message(capped)).toBe("must keep every entry up to 2100");
    }
  });

  it("d36_open_series_reach_the_horizon_or_the_viewed_month_within_60_months", () => {
    const today = "2026-11-12";
    expect(openUntil(today, "2026-11-30")).toBe("2027-10-31");
    expect(openUntil(today, "2028-03-31")).toBe("2028-03-31");
    expect(openUntil(today, "2040-01-31")).toBe("2031-10-31");
    expect(openUntil("2099-06-01", "2099-06-30")).toBe("2100-05-31");
  });

  it("sol299_open_dates_start_after_the_day_the_series_has_grown_through", () => {
    const until = "2027-10-31";
    expect(openDates("month", ["2027-07-15"], until, "2027-09-30")).toEqual(["2027-10-15"]);
    expect(openDates("month", ["2027-07-20"], until, "2027-09-30"), "moved to a later day").toEqual(["2027-10-20"]);
    expect(openDates("week", ["2027-10-10"], until, "2027-10-17"), "moved to a later weekday").toEqual([
      "2027-10-24",
      "2027-10-31",
    ]);
    expect(openDates("month", ["2027-09-15"], until, "2027-10-31")).toEqual([]);
    expect(openDates("week", ["2031-11-28"], "2032-01-09", "2031-12-31"), "a month that ends inside a week").toEqual([
      "2032-01-02",
      "2032-01-09",
    ]);
  });

  it("d36_open_dates_fill_up_to_until_by_step", () => {
    const until = "2027-10-31";
    expect(openDates("month", ["2027-08-15"], until)).toEqual(["2027-09-15", "2027-10-15"]);
    expect(openDates("month", ["2027-10-15"], until)).toEqual([]);
    expect(openDates("week", ["2027-10-15"], until)).toEqual(["2027-10-22", "2027-10-29"]);
    expect(openDates("year", ["2026-12-01"], until)).toEqual([]);
    expect(openDates("week", [], until)).toEqual([]);
  });

  it("sol295_an_edit_keeps_or_sets_the_paid_month", () => {
    const paid: Transaction = { ...saved("bill"), date: "2027-01-04", bill_month: "2026-12" };

    expect(editedMonth(paid, undefined)).toBe("2026-12-01");
    expect(editedMonth(paid, null)).toBe("2026-12-01");
    expect(editedMonth(paid, "2027-01")).toBe("2027-01-01");
    expect(field(() => editedMonth(paid, "2027-13"))).toBe("bill_month");
    expect(field(() => editedMonth(saved("bill"), "2026-11"))).toBe("bill_month");
    expect(editedMonth(saved("bill"), undefined)).toBeNull();
  });
});
