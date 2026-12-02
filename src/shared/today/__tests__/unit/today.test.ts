import { afterEach, describe, expect, it, vi } from "vitest";

import { saoPauloDate, todaySaoPaulo } from "../../today.ts";

describe("todaySaoPaulo", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("SOLDI_TODAY is ignored without SOLDI_TEST_CLOCK", () => {
    vi.stubEnv("SOLDI_TEST_CLOCK", undefined);
    vi.stubEnv("SOLDI_TODAY", "2000-01-01");

    expect(todaySaoPaulo()).toBe(saoPauloDate(new Date()));
  });

  it("SOLDI_TODAY fakes the day only when it is a valid date", () => {
    vi.stubEnv("SOLDI_TEST_CLOCK", "1");
    vi.stubEnv("SOLDI_TODAY", "2026-11-16");
    expect(todaySaoPaulo()).toBe("2026-11-16");

    for (const invalid of ["2026-02-30", "16/11/2026", "2026-13-01"]) {
      vi.stubEnv("SOLDI_TODAY", invalid);
      expect(todaySaoPaulo()).toBe(saoPauloDate(new Date()));
    }

    vi.stubEnv("SOLDI_TODAY", undefined);
    expect(todaySaoPaulo()).toBe(saoPauloDate(new Date()));
  });

  it("the day turns at midnight in São Paulo", () => {
    expect(saoPauloDate(new Date("2026-11-06T02:59:59Z"))).toBe("2026-11-05");
    expect(saoPauloDate(new Date("2026-11-06T03:00:00Z"))).toBe("2026-11-06");
  });
});
