import { describe, expect, it } from "vitest";

import { AppError } from "../../../http/problem.ts";
import { dueDate, faturaDue, monthEnd, parseMonth } from "../../calendar.ts";

const field = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.problem.errors?.[0]?.field;
    throw error;
  }
  throw new Error("no error thrown");
};

describe("calendar", () => {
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

  it("months_are_exactly_yyyy_mm", () => {
    expect(parseMonth("2026-11")).toBe("2026-11-01");
    expect(parseMonth("2000-01")).toBe("2000-01-01");
    expect(parseMonth("2100-12")).toBe("2100-12-01");
    for (const text of [
      "1999-12",
      "2101-01",
      "9999-12",
      "0001-01",
      "2026-13",
      "2026-00",
      "2026-1",
      "26-11",
      "2026/11",
      "+202-11",
      "2026-11-01",
      "２０２６-11",
      "",
    ]) {
      expect(
        field(() => parseMonth(text)),
        text,
      ).toBe("month");
    }
  });

  it("a_month_ends_on_its_last_calendar_day", () => {
    expect(monthEnd("2026-11-01")).toBe("2026-11-30");
    expect(monthEnd("2028-02-01")).toBe("2028-02-29");
    expect(monthEnd("2026-12-01")).toBe("2026-12-31");
    expect(monthEnd("9999-12-01")).toBe("9999-12-31");
  });

  it("d28_a_spend_joins_the_fatura_its_closing_day_puts_it_in", () => {
    expect(faturaDue("2026-11-02", 3, 10)).toBe("2026-11-10");
    expect(faturaDue("2026-11-03", 3, 10)).toBe("2026-12-10");
    expect(faturaDue("2026-11-20", 25, 5)).toBe("2026-12-05");
    expect(faturaDue("2026-12-26", 25, 5)).toBe("2027-02-05");
    expect(faturaDue("2027-02-28", 31, 31)).toBe("2027-04-30");
  });

  it("rule_6_a_late_due_day_falls_on_the_months_last_day", () => {
    expect(dueDate("2026-11-01", 31)).toBe("2026-11-30");
    expect(dueDate("2027-02-01", 29)).toBe("2027-02-28");
    expect(dueDate("2028-02-01", 29)).toBe("2028-02-29");
    expect(dueDate("2026-12-01", 31)).toBe("2026-12-31");
    expect(dueDate("2026-11-01", 5)).toBe("2026-11-05");
  });

  it("a_spend_joins_the_fatura_that_closes_after_it", () => {
    for (const [on, closing, due, expected] of [
      ["2026-11-02", 3, 10, "2026-11-10"],
      ["2026-11-03", 3, 10, "2026-12-10"],
      ["2026-12-05", 3, 10, "2027-01-10"],
      ["2026-11-27", 28, 5, "2026-12-05"],
      ["2026-11-28", 28, 5, "2027-01-05"],
      ["2026-02-27", 31, 10, "2026-03-10"],
      ["2026-02-28", 31, 10, "2026-04-10"],
      ["2026-02-10", 20, 31, "2026-02-28"],
      ["2026-11-02", 10, 10, "2026-12-10"],
      ["2028-02-28", 31, 10, "2028-03-10"],
      ["2028-02-29", 31, 10, "2028-04-10"],
    ] as const) {
      expect(faturaDue(on, closing, due), `${on} ${closing} ${due}`).toBe(expected);
    }
  });
});
