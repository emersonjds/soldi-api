import { describe, expect, it } from "vitest";

import { roundMoney } from "../../money.ts";

describe("roundMoney", () => {
  it("rounds half to even at 2 places (D7)", () => {
    expect(roundMoney("0.125").toFixed(2)).toBe("0.12");
    expect(roundMoney("0.135").toFixed(2)).toBe("0.14");
  });
});
