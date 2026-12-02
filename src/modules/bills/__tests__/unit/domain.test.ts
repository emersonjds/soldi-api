import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import {
  autoPaid,
  billMonths,
  check,
  checkMonth,
  checkOccurrence,
  checkPlan,
  installmentOf,
  type MonthBill,
  planPatch,
  stopMonth,
} from "../../domain.ts";
import type { CreateBill } from "../../schemas.ts";

const NIL = "00000000-0000-0000-0000-000000000000";

const bill = (name: string, amount: string, dueDay: number): CreateBill => ({
  name,
  amount,
  due_day: dueDay,
  category_id: NIL,
  closing_day: null,
  installments: null,
  last_month: null,
  variable: false,
});

const card = (amount: string | null, closingDay: number): CreateBill => ({
  ...bill("Porto", "1", 10),
  amount,
  closing_day: closingDay,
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

const monthBill = (closingDay: number | null, lastMonth: string | null, installments: number | null): MonthBill => ({
  id: NIL,
  name: "Aluguel",
  icon: "home",
  color: "cat-6",
  amount: closingDay === null ? "1500.00" : null,
  due_day: 24,
  closing_day: closingDay,
  active_since: "2026-11-27",
  last_month: lastMonth,
  installments,
  variable: false,
});

describe("bills domain", () => {
  it("a_valid_bill_comes_back_trimmed", () => {
    expect(check(bill("  Aluguel ", "1500.00", 31), "")).toEqual(bill("Aluguel", "1500.00", 31));
    expect(() => check(bill("x".repeat(100), "0.01", 1), "")).not.toThrow();
  });

  it("each_rule_names_its_field_with_the_prefix", () => {
    for (const [input, expected] of [
      [bill(" ", "10", 5), "bills[1].name"],
      [bill("x".repeat(101), "10", 5), "bills[1].name"],
      [bill("a\0b", "10", 5), "bills[1].name"],
      [bill("Luz", "0", 5), "bills[1].amount"],
      [bill("Luz", "-1", 5), "bills[1].amount"],
      [bill("Luz", "10.555", 5), "bills[1].amount"],
      [bill("Luz", "10000000000", 5), "bills[1].amount"],
      [bill("Luz", "10", 0), "bills[1].due_day"],
      [bill("Luz", "10", 32), "bills[1].due_day"],
    ] as const) {
      expect(
        field(() => check(input, "bills[1].")),
        input.name,
      ).toBe(expected);
    }
  });

  it("a_card_has_a_closing_day_and_no_amount_a_conta_fixa_the_reverse", () => {
    expect(check(card(null, 31), "")).toEqual(card(null, 31));
    for (const [input, expected] of [
      [{ ...bill("Luz", "1", 5), amount: null }, "amount"],
      [card("10", 3), "amount"],
      [card(null, 0), "closing_day"],
      [card(null, 32), "closing_day"],
    ] as const) {
      expect(field(() => check(input, ""))).toBe(expected);
    }
  });

  it("only_a_card_comes_without_a_category", () => {
    expect(field(() => check({ ...bill("Luz", "1", 5), category_id: null }, "bills[0]."))).toBe("bills[0].category_id");
    const uncategorized = { ...card(null, 3), category_id: null };
    expect(check(uncategorized, "")).toEqual(uncategorized);
  });

  it("d44_a_card_is_never_variable", () => {
    expect(check({ ...bill("Luz", "180", 25), variable: true }, "").variable).toBe(true);
    expect(field(() => check({ ...card(null, 3), variable: true }, "bills[0]."))).toBe("bills[0].variable");
  });

  it("d35_a_parcela_counts_back_from_the_last_month", () => {
    const last = "2027-01-01";
    expect(installmentOf("2027-01-01", last, 6)).toBe(6);
    expect(installmentOf("2026-12-01", last, 6)).toBe(5);
    expect(installmentOf("2026-08-01", last, 6)).toBe(1);
    expect(installmentOf("2026-07-01", last, 6)).toBeNull();
    expect(installmentOf("2027-02-01", last, 6)).toBeNull();
  });

  it("d35_parar_keeps_this_month_or_a_month_paid_ahead", () => {
    expect(stopMonth("2026-11-12", null)).toBe("2026-11-01");
    expect(stopMonth("2026-11-12", "2026-10-05")).toBe("2026-11-01");
    expect(stopMonth("2026-11-12", "2026-12-03")).toBe("2026-12-01");
  });

  it("d35_a_plan_needs_both_fields_2_to_60_parcelas_and_no_card", () => {
    const plan = (installments: number | null, lastMonth: string | null): CreateBill => ({
      ...bill("Fies", "300", 10),
      installments,
      last_month: lastMonth,
    });
    expect(() => check(plan(6, "2027-01-01"), "")).not.toThrow();
    for (const [input, expected] of [
      [plan(6, null), "last_month"],
      [plan(null, "2027-01-01"), "installments"],
      [plan(1, "2027-01-01"), "installments"],
      [plan(61, "2027-01-01"), "installments"],
      [{ ...card(null, 3), installments: 6, last_month: "2027-01-01" }, "installments"],
    ] as const) {
      expect(field(() => check(input, ""))).toBe(expected);
    }
    const november = "2026-11-01";
    expect(() => checkPlan(6, "2027-01-01", november)).not.toThrow();
    expect(() => checkPlan(6, november, november)).not.toThrow();
    expect(() => checkPlan(6, "2027-05-01", november)).not.toThrow();
    for (const last of ["2026-10-01", "2027-06-01", "2027-01-05"]) {
      expect(
        field(() => checkPlan(6, last, november)),
        last,
      ).toBe("last_month");
    }
  });

  it("sol161_null_installments_and_last_month_drop_the_plan", () => {
    const last = "2027-01-01";
    expect(planPatch(undefined, undefined)).toEqual({ kind: "keep" });
    expect(planPatch(6, last)).toEqual({ kind: "set", installments: 6, lastMonth: last });
    expect(planPatch(null, null)).toEqual({ kind: "drop" });
    for (const [installments, lastMonth] of [
      [6, undefined],
      [undefined, last],
      [null, undefined],
      [undefined, null],
      [6, null],
      [null, last],
    ] as const) {
      expect(
        field(() => planPatch(installments, lastMonth)),
        `${installments} ${lastMonth}`,
      ).toBe("last_month");
    }
  });

  it("d56_a_month_override_needs_an_amount_above_zero_or_a_skip", () => {
    expect(checkMonth({ amount: "1100.00", skipped: false })).toEqual({ amount: "1100.00", skipped: false });
    expect(() => checkMonth({ skipped: true })).not.toThrow();
    expect(() => checkMonth({ amount: "1100.00", skipped: true })).not.toThrow();
    for (const [amount, skipped] of [
      [null, false],
      ["0", false],
      ["-1", true],
      ["1.001", false],
      ["10000000000", false],
    ] as const) {
      expect(
        slug(() => checkMonth({ amount, skipped })),
        `${amount} ${skipped}`,
      ).toBe("validation");
    }
  });

  it("d56_only_a_conta_inside_its_run_takes_a_month_override", () => {
    const fixa = monthBill(null, null, null);
    expect(() => checkOccurrence(fixa, "2026-11-01"), "active_since's month").not.toThrow();
    expect(() => checkOccurrence(fixa, "2027-06-01")).not.toThrow();
    expect(slug(() => checkOccurrence(fixa, "2026-10-01"))).toBe("month-outside-bill");
    const stopped = monthBill(null, "2026-12-01", null);
    expect(slug(() => checkOccurrence(stopped, "2027-01-01"))).toBe("month-outside-bill");
    const parcelada = monthBill(null, "2027-02-01", 4);
    expect(() => checkOccurrence(parcelada, "2027-02-01")).not.toThrow();
    expect(slug(() => checkOccurrence(parcelada, "2027-03-01"))).toBe("month-outside-bill");
    expect(slug(() => checkOccurrence(monthBill(3, null, null), "2026-12-01"))).toBe("card-month");
  });
});

/** `months/domain.rs` fixtures: a conta fixa owing since 2026-01-01, a card, and a skipped month. */
const fixed = (amount: string, dueDay: number): MonthBill => ({
  ...monthBill(null, null, null),
  amount,
  due_day: dueDay,
  active_since: "2026-01-01",
});

const auto = (owing: MonthBill, after: string, today: string): string[] =>
  autoPaid(owing, billMonths([]), after, "2026-01-01", today);

describe("auto-pay domain", () => {
  it("d56_auto_pay_never_pays_a_skipped_month", () => {
    const overrides = billMonths([{ bill_id: NIL, month: "2026-10-01", amount: null, skipped: true }]);
    expect(autoPaid(fixed("1500", 10), overrides, "2026-09-20", "2026-01-01", "2026-11-25")).toEqual(["2026-11-10"]);
  });

  it("d55_a_fixed_conta_pays_on_each_due_day_after_the_watermark", () => {
    const on = (dueDay: number) => auto(fixed("1500", dueDay), "2026-09-20", "2026-11-25");
    expect(on(10)).toEqual(["2026-10-10", "2026-11-10"]);
    expect(on(20)).toEqual(["2026-10-20", "2026-11-20"]);
    expect(on(25)).toEqual(["2026-09-25", "2026-10-25", "2026-11-25"]);
    expect(on(26)).toEqual(["2026-09-26", "2026-10-26"]);
  });

  it("d55_variable_and_cards_never_pay_themselves", () => {
    expect(auto({ ...fixed("200", 10), variable: true }, "2026-09-20", "2026-11-25")).toEqual([]);
    const nubank: MonthBill = { ...fixed("0", 10), amount: null, closing_day: 3 };
    expect(auto(nubank, "2026-09-20", "2026-11-25")).toEqual([]);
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

  it("d55_the_watermark_day_itself_is_never_paid_again", () => {
    const rent = fixed("1500", 10);
    expect(auto(rent, "2026-10-10", "2026-11-25")).toEqual(["2026-11-10"]);
    expect(auto(rent, "2026-11-10", "2026-11-25")).toEqual([]);
  });
});
