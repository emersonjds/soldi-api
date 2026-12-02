import { monthOf, yearOf } from "../../shared/calendar/calendar.ts";
import { AppError } from "../../shared/http/problem.ts";
import { Money, percent, roundMoney } from "../../shared/money/money.ts";
import type { Cofrinho, Cofrinhos, NextContribution } from "./schemas.ts";

/** `Economia` itself (`parent`) or one of its active subcategories, with its balance. */
export type Balance = {
  category_id: string;
  name: string;
  icon: string;
  color: string;
  target: string | null;
  deadline: string | null;
  note: string | null;
  parent: boolean;
  balance: string;
};

/** The months from `today`'s to `deadline`'s, both included; at least one. */
export const monthsLeft = (today: string, deadline: string): number =>
  Math.max((yearOf(deadline) - yearOf(today)) * 12 + monthOf(deadline) - monthOf(today) + 1, 1);

export const cofrinho = (row: Balance, today: string): Cofrinho => {
  const balance = new Money(row.balance);
  const target = row.target === null ? null : new Money(row.target);
  const done = target !== null && balance.gte(target);
  const progress = target === null ? null : percent(balance, target);
  const suggestion =
    target === null || row.deadline === null || done
      ? null
      : roundMoney(target.minus(balance).div(monthsLeft(today, row.deadline))).toFixed(2);
  return {
    category_id: row.category_id,
    name: row.parent ? "Sem objetivo" : row.name,
    icon: row.icon,
    color: row.color,
    target: target?.toFixed(2) ?? null,
    deadline: row.deadline,
    note: row.note,
    balance: balance.toFixed(2),
    progress_pct: progress !== null && new Money(progress).gt(100) ? "100.0" : progress,
    done,
    monthly_suggestion: suggestion,
    parent: row.parent,
    next_contribution: null,
  };
};

/** Rust's `String` order: by code unit, not by locale. */
const byText = (left: string, right: string): number => {
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

export const cofrinhos = (
  rows: Balance[],
  savedThisMonth: string,
  next: Map<string, NextContribution>,
  today: string,
): Cofrinhos => ({
  total_saved: rows.reduce((sum, row) => sum.plus(row.balance), new Money(0)).toFixed(2),
  saved_this_month: new Money(savedThisMonth).toFixed(2),
  items: rows
    .filter((row) => !row.parent || new Money(row.balance).gt(0))
    .map((row) => ({ ...cofrinho(row, today), next_contribution: next.get(row.category_id) ?? null }))
    .sort(
      (left, right) =>
        Number(left.done) - Number(right.done) || byText(left.name.toLowerCase(), right.name.toLowerCase()),
    ),
});

export const notACofrinho = (): AppError =>
  AppError.rule("not-a-cofrinho", "The category is neither Economia nor one of its subcategories.");
