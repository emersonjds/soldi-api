import { Decimal } from "decimal.js";

import { AppError } from "../../shared/http/problem.ts";
import { Money } from "../../shared/money/money.ts";

/** D58: each cofrinho's lowest running balance, by cofrinho id. */
export type LowestDays = Map<string, Decimal>;

/**
 * D58 (B3): the lowest running balance over the days from `opening` to `today`, zero before any movement; `days` are
 * `[date, signed amount]` rows in any order.
 */
export const lowest = (days: [string, string][], opening: string, today: string): Decimal => {
  const byDay = new Map<string, Decimal>();
  for (const [date, amount] of days) {
    if (date >= opening && date <= today) byDay.set(date, (byDay.get(date) ?? new Money(0)).plus(amount));
  }
  let running: Decimal = new Money(0);
  let low: Decimal = new Money(0);
  for (const [, amount] of [...byDay].sort(([earlier], [later]) => earlier.localeCompare(later))) {
    running = running.plus(amount);
    low = Decimal.min(low, running);
  }
  return low;
};

/** D58 (B5): refuses when a cofrinho's lowest day falls below zero and below its lowest before. */
export const checkNeverNegative = (before: LowestDays, after: LowestDays): void => {
  const worse = [...after].some(([id, low]) => low.lt(0) && low.lt(before.get(id) ?? 0));
  if (worse) throw AppError.rule("insufficient-cofrinho", "The cofrinho would hold less than nothing on some day.");
};

/** D58: a resgate is dated today or earlier. */
export const checkResgateDate = (date: string, today: string): void => {
  if (date > today) throw AppError.rule("future-resgate", "A resgate is dated today or earlier.");
};

export const checkEmpty = (balance: string): void => {
  if (new Money(balance).gt(0)) {
    throw AppError.rule("cofrinho-not-empty", "Withdraw everything before archiving the cofrinho.");
  }
};

export const checkNoBill = (hasBill: boolean): void => {
  if (hasBill) throw AppError.rule("cofrinho-has-bill", "Delete the conta fixa that saves into this cofrinho first.");
};
