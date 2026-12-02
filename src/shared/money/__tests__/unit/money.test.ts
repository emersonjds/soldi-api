import { describe, expect, it } from "vitest";

import { AppError } from "../../../http/problem.ts";
import { checkMoney, roundMoney } from "../../money.ts";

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
