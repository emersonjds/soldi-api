import { describe, expect, it } from "vitest";

import { type Balance, cofrinho, cofrinhos, monthsLeft } from "../../domain.ts";
import type { Cofrinhos } from "../../schemas.ts";

const NIL = "00000000-0000-0000-0000-000000000000";

const row = (name: string, target: string | null, deadline: string | null, balance: string): Balance => ({
  category_id: NIL,
  name,
  icon: "plane",
  color: "cat-3",
  target,
  deadline,
  note: null,
  parent: false,
  balance,
});

describe("cofrinhos domain", () => {
  it("deposits_500_and_a_resgate_of_200_leave_300_at_three_percent", () => {
    const reserva = cofrinho(row("Reserva", "10000", "2027-06-30", "300"), "2026-11-05");

    expect(reserva.balance).toBe("300.00");
    expect(reserva.progress_pct).toBe("3.0");
    expect(reserva.done).toBe(false);
    expect(reserva.monthly_suggestion).toBe("1212.50");
  });

  it("a_suggestion_counts_this_month_and_the_deadlines_and_rounds_half_even", () => {
    expect(monthsLeft("2026-11-05", "2027-06-30")).toBe(8);
    expect(monthsLeft("2026-11-05", "2026-11-30")).toBe(1);
    expect(monthsLeft("2026-11-05", "2025-01-01")).toBe(1);
    const suggestion = (balance: string) =>
      cofrinho(row("Carro", "100.05", "2027-01-31", balance), "2026-11-05").monthly_suggestion;
    expect(suggestion("0")).toBe("33.35");
    expect(suggestion("100.04")).toBe("0.00");
    expect(cofrinho(row("Casa", "0.25", "2026-12-31", "0"), "2026-11-05").monthly_suggestion).toBe("0.12");
    expect(cofrinho(row("Casa", "10", null, "0"), "2026-11-05").monthly_suggestion).toBeNull();
  });

  it("sol197_a_past_deadline_is_overdue_with_no_suggestion_and_this_months_still_suggests", () => {
    const today = "2026-11-05";
    const past = cofrinho(row("Carro", "1000", "2026-10-31", "100"), today);
    const thisMonth = cofrinho(row("Carro", "1000", "2026-11-30", "100"), today);
    const dueToday = cofrinho(row("Carro", "1000", today, "100"), today);
    const donePast = cofrinho(row("Carro", "100", "2026-10-31", "100"), today);
    const noTarget = cofrinho(row("Carro", null, "2026-10-31", "100"), today);
    const noDeadline = cofrinho(row("Carro", "1000", null, "100"), today);

    expect([past.overdue, past.monthly_suggestion]).toEqual([true, null]);
    expect([thisMonth.overdue, thisMonth.monthly_suggestion]).toEqual([false, "900.00"]);
    expect([dueToday.overdue, dueToday.monthly_suggestion]).toEqual([false, "900.00"]);
    expect([donePast.overdue, noTarget.overdue, noDeadline.overdue]).toEqual([false, false, false]);
  });

  it("done_is_a_balance_at_the_target_and_progress_stops_at_100", () => {
    const today = "2026-11-05";
    const at = cofrinho(row("Viagem", "100", "2027-01-31", "100"), today);
    const over = cofrinho(row("Viagem", "100", null, "250"), today);
    const none = cofrinho(row("Estudos", null, null, "250"), today);

    expect([at.done, over.done, none.done]).toEqual([true, true, false]);
    expect(at.monthly_suggestion).toBeNull();
    expect(over.progress_pct).toBe("100.0");
    expect(none.progress_pct).toBeNull();
  });

  it("the_list_puts_done_last_then_names_and_economia_only_with_money", () => {
    const economia = (balance: string): Balance => ({ ...row("Economia", null, null, balance), parent: true });
    const rows = (parent: string): Balance[] => [
      row("viagem", "10", null, "10"),
      row("Reserva", null, null, "5"),
      economia(parent),
      row("Carro", null, null, "-2"),
    ];

    const list = cofrinhos(rows("0"), "7", new Map(), "2026-11-05");
    const withMoney = cofrinhos(rows("3"), "7", new Map(), "2026-11-05");

    const names = (value: Cofrinhos) => value.items.map((item) => item.name);
    expect(names(list)).toEqual(["Carro", "Reserva", "viagem"]);
    expect(list.total_saved).toBe("13.00");
    expect(list.saved_this_month).toBe("7.00");
    expect(names(withMoney)).toEqual(["Carro", "Reserva", "Sem objetivo", "viagem"]);
    expect(withMoney.items[2]?.parent).toBe(true);
    expect(withMoney.total_saved).toBe("16.00");
  });

  it("names_equal_ignoring_case_keep_their_order", () => {
    const sorted = cofrinhos(
      [row("viagem", null, null, "1"), row("Viagem", null, null, "2"), row("Carro", null, null, "3")],
      "0",
      new Map(),
      "2026-11-05",
    );

    expect(sorted.items.map((item) => [item.name, item.balance])).toEqual([
      ["Carro", "3.00"],
      ["viagem", "1.00"],
      ["Viagem", "2.00"],
    ]);
  });

  it("sol233_an_accented_name_sorts_with_its_letter", () => {
    const sorted = cofrinhos(
      [row("Zebra", null, null, "1"), row("Água", null, null, "2")],
      "0",
      new Map(),
      "2026-11-05",
    );

    expect(sorted.items.map((item) => item.name)).toEqual(["Água", "Zebra"]);
  });
});
