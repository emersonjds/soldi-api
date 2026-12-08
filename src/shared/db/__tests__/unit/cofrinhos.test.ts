import { describe, expect, it } from "vitest";

import { AppError } from "../../../http/problem.ts";
import { Money } from "../../../money/money.ts";
import {
  checkEmpty,
  checkGuardarDate,
  checkLowest,
  checkResgateDate,
  type LowestDays,
  lowest,
} from "../../cofrinhos.ts";

const slug = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.problem.type.replace("urn:soldi:error:", "");
    throw error;
  }
  throw new Error("expected an error");
};

describe("cofrinho guard", () => {
  it("archiving_with_money_and_a_resgate_dated_after_today_are_refused", () => {
    expect(slug(() => checkEmpty("0.01"))).toBe("cofrinho-not-empty");
    expect(() => checkEmpty("0")).not.toThrow();
    const today = "2026-11-30";
    expect(slug(() => checkResgateDate("2026-12-01", today))).toBe("future-resgate");
    expect(() => checkResgateDate(today, today)).not.toThrow();
  });

  it("solm86_a_guardar_dated_after_today_is_refused", () => {
    const today = "2026-11-30";
    expect(slug(() => checkGuardarDate("2026-12-01", today))).toBe("future-guardar");
    expect(() => checkGuardarDate(today, today)).not.toThrow();
  });

  it("d58_the_lowest_day_nets_each_day_from_the_opening_to_today", () => {
    const opening = "2026-11-01";
    const today = "2026-11-30";
    const rows: [string, string][] = [
      ["2026-11-10", "500"],
      ["2026-11-05", "-300"],
      ["2026-11-10", "-100"],
      ["2026-10-31", "-50"],
      ["2026-12-01", "-900"],
    ];
    const low = (days: [string, string][]) => lowest(days, opening, today).toFixed(2);

    expect(low(rows)).toBe("-300.00");
    expect(low(rows.slice(0, 1))).toBe("0.00");
    expect(
      low([
        ["2026-11-10", "-500"],
        ["2026-11-10", "500"],
      ]),
    ).toBe("0.00");
    expect(
      low([
        ["2026-11-02", "500"],
        ["2026-11-20", "-600"],
      ]),
    ).toBe("-100.00");
    expect(low([])).toBe("0.00");
  });

  it("d58_a_write_is_refused_only_below_zero_and_below_the_lowest_day_before", () => {
    const reserva = "00000000-0000-0000-0000-000000000001";
    const viagem = "00000000-0000-0000-0000-000000000002";
    const days = (rows: [string, string][]): LowestDays => new Map(rows.map(([id, low]) => [id, new Money(low)]));
    const check = (before: [string, string][], after: [string, string][]) => () =>
      checkLowest(days(before), days(after));

    expect(check([[reserva, "0"]], [[reserva, "0"]])).not.toThrow();
    expect(check([[reserva, "0"]], [])).not.toThrow();
    expect(slug(check([[reserva, "0"]], [[reserva, "-0.01"]]))).toBe("insufficient-cofrinho");
    expect(slug(check([], [[viagem, "-1"]]))).toBe("insufficient-cofrinho");
    expect(check([[reserva, "-400"]], [[reserva, "-300"]])).not.toThrow();
    expect(
      check(
        [
          [reserva, "-400"],
          [viagem, "0"],
        ],
        [[reserva, "-400"]],
      ),
    ).not.toThrow();
    expect(slug(check([[reserva, "-400"]], [[reserva, "-400.01"]]))).toBe("insufficient-cofrinho");
  });
});
