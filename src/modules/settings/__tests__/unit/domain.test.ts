import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import { Money } from "../../../../shared/money/money.ts";
import { apply, checkMoney, checkTiers, suggest, suggestionWindow } from "../../domain.ts";
import type { Settings, Suggestion, UpdateSettings } from "../../schemas.ts";

/** Decimal equality, as `rust_decimal` compares `50` and `50.00`. */
const cents = (value: string | null): string | null => (value === null ? null : new Money(value).toFixed(2));

const field = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.problem.errors?.[0]?.field ?? "";
    throw error;
  }
  throw new Error("expected a validation error");
};

const defaults = (): Settings => ({
  opening_balance: "0.00",
  opening_date: "2026-11-05",
  tier_red: "-500.00",
  tier_zero: "0.00",
  tier_yellow: "1000.00",
  tier_green: "2000.00",
  currency: "BRL",
  savings_target_pct: null,
  daily_estimate: null,
  daily_estimate_on: false,
});

const estimate = (value: string | undefined, on: boolean | undefined): UpdateSettings => ({
  ...(value !== undefined && { daily_estimate: value }),
  ...(on !== undefined && { daily_estimate_on: on }),
});

const suggested = (total: string, today: string, opening: string): Suggestion | null => {
  const window = suggestionWindow(today, opening);
  return window === undefined ? null : suggest(total, ...window);
};

describe("settings domain", () => {
  it("r_v_a_daily_estimate_is_0_01_to_10000_00_with_cents", () => {
    for (const [text, stored] of [
      ["50", "50.00"],
      ["50.00", "50.00"],
      ["0.01", "0.01"],
      ["10000.00", "10000.00"],
    ] as const) {
      expect(cents(apply(defaults(), estimate(text, undefined)).daily_estimate), text).toBe(stored);
    }
    for (const text of ["0", "0.00", "-5.00", "0.001", "50.005", "10000.01"]) {
      expect(
        field(() => apply(defaults(), estimate(text, undefined))),
        text,
      ).toBe("daily_estimate");
    }
  });

  it("r_v_on_needs_a_value", () => {
    expect(field(() => apply(defaults(), estimate(undefined, true)))).toBe("daily_estimate_on");
    const valued = apply(defaults(), estimate("50.00", undefined));
    expect(field(() => apply(valued, { daily_estimate: null, daily_estimate_on: true }))).toBe("daily_estimate_on");
    const both = apply(defaults(), estimate("50.00", true));
    expect(cents(both.daily_estimate)).toBe("50.00");
    expect(both.daily_estimate_on).toBe(true);
  });

  it("r_v_clearing_the_value_turns_it_off", () => {
    const on = apply(defaults(), estimate("50.00", true));

    const cleared = apply(on, { daily_estimate: null });

    expect(cleared.daily_estimate).toBeNull();
    expect(cleared.daily_estimate_on).toBe(false);
  });

  it("toggling_keeps_the_value", () => {
    const on = apply(defaults(), estimate("50.00", true));

    const off = apply(on, estimate(undefined, false));
    expect(cents(off.daily_estimate)).toBe("50.00");
    expect(off.daily_estimate_on).toBe(false);

    const again = apply(off, estimate(undefined, true));
    expect(cents(again.daily_estimate)).toBe("50.00");
    expect(again.daily_estimate_on).toBe(true);
  });

  it("e16_the_window_starts_at_the_opening_date", () => {
    expect(suggestionWindow("2026-11-28", "2026-08-20")).toEqual(["2026-08-20", "2026-10-31"]);
    expect(suggested("2650.00", "2026-11-28", "2026-08-20")).toEqual({
      amount: "36.30",
      from: "2026-08-20",
      to: "2026-10-31",
    });
  });

  it("e17_half_even", () => {
    const amount = (total: string) => suggested(total, "2026-11-28", "2026-01-01")?.amount;
    expect(amount("4600.46")).toBe("50.00");
    expect(amount("4601.38")).toBe("50.02");
    const window = suggested("4600.46", "2026-11-28", "2026-01-01");
    expect([window?.from, window?.to]).toEqual(["2026-08-01", "2026-10-31"]);
  });

  it("e18_too_little_history", () => {
    expect(suggestionWindow("2026-11-28", "2026-10-10")).toBeUndefined();
    expect(suggestionWindow("2026-11-28", "2026-10-04")).toEqual(["2026-10-04", "2026-10-31"]);
    expect(suggestionWindow("2026-11-28", "2026-11-02")).toBeUndefined();
  });

  it("e19_nothing_spent", () => {
    expect(suggested("0", "2026-11-28", "2026-01-01")).toBeNull();
  });

  it("x2_an_amount_that_cannot_be_saved", () => {
    expect(suggested("0.10", "2026-11-28", "2026-01-01")).toBeNull();
    expect(suggested("920000.92", "2026-11-28", "2026-01-01")).toBeNull();
  });

  it("money_has_at_most_two_places_and_fits_numeric_12_2", () => {
    expect(checkMoney("x", "10.5")).toBe("10.5");
    expect(checkMoney("x", "-10.50")).toBe("-10.50");
    expect(() => checkMoney("x", "10.500")).not.toThrow();
    expect(field(() => checkMoney("x", "10.555"))).toBe("x");
    expect(() => checkMoney("x", "9999999999.99")).not.toThrow();
    expect(() => checkMoney("x", "10000000000")).toThrow(AppError);
    expect(() => checkMoney("x", "-10000000000")).toThrow(AppError);
  });

  it("tiers_must_strictly_increase", () => {
    const check = (red: string, zero: string, yellow: string, green: string) => () =>
      checkTiers(red, zero, yellow, green);
    expect(check("-500", "0", "1000", "2000")).not.toThrow();
    expect(field(check("0", "0", "1000", "2000"))).toBe("tier_zero");
    expect(field(check("-500", "0", "-1", "2000"))).toBe("tier_yellow");
    expect(field(check("-500", "0", "1000", "1000"))).toBe("tier_green");
  });

  it("a_patch_changes_only_what_it_names_and_is_checked_whole", () => {
    const next = apply(defaults(), { opening_balance: "1234.56", tier_green: "3000" });

    expect(cents(next.opening_balance)).toBe("1234.56");
    expect(cents(next.tier_green)).toBe("3000.00");
    expect(next.tier_yellow).toBe("1000.00");
    expect(next.opening_date).toBe(defaults().opening_date);
    expect(next.currency).toBe("BRL");

    const cleared = apply(next, { opening_date: "2026-01-01" });
    expect(cleared.opening_date).toBe("2026-01-01");
  });

  it("a_patch_switches_the_currency", () => {
    const next = apply(defaults(), { currency: "GBP" });

    expect(next.currency).toBe("GBP");
    expect(next.tier_red).toBe("-500.00");
  });

  it("a_patch_breaking_a_rule_names_the_field", () => {
    expect(field(() => apply(defaults(), { tier_zero: "-600" }))).toBe("tier_zero");
    expect(field(() => apply(defaults(), { tier_red: "-500.001" }))).toBe("tier_red");
  });
});
