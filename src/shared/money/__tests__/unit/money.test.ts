import { describe, expect, it } from "vitest";

import { AppError } from "../../../http/problem.ts";
import { checkMoney, Money, percent, roundMoney } from "../../money.ts";

describe("percent", () => {
  it("percentages_round_half_to_even_and_a_rounded_zero_has_no_sign", () => {
    const of = (part: string, whole: string) => percent(new Money(part), new Money(whole));
    expect([of("1", "400"), of("3", "400"), of("-1", "400"), of("-0.06", "100")]).toEqual([
      "0.2",
      "0.8",
      "-0.2",
      "-0.1",
    ]);
    expect([of("-0.01", "1000.00"), of("-0.05", "100.00"), of("0.01", "-1000"), of("0", "-5")]).toEqual(
      Array(4).fill("0.0"),
    );
    expect(of("1", "0")).toBeNull();
  });
});

describe("roundMoney", () => {
  it("rounds half to even at 2 places (D7)", () => {
    expect(roundMoney("0.125").toFixed(2)).toBe("0.12");
    expect(roundMoney("0.135").toFixed(2)).toBe("0.14");
  });
});

describe("checkMoney", () => {
  it("money_has_at_most_two_places_and_fits_numeric_12_2", () => {
    expect(checkMoney("x", "10.5")).toBe("10.5");
    expect(checkMoney("x", "-10.50")).toBe("-10.50");
    expect(() => checkMoney("x", "10.500")).not.toThrow();
    expect(() => checkMoney("x", "10.555")).toThrow(
      expect.objectContaining({
        problem: expect.objectContaining({ errors: [expect.objectContaining({ field: "x" })] }),
      }),
    );
    expect(() => checkMoney("x", "9999999999.99")).not.toThrow();
    expect(() => checkMoney("x", "10000000000")).toThrow(AppError);
    expect(() => checkMoney("x", "-10000000000")).toThrow(AppError);
  });
});
