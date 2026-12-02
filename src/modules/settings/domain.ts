import type { Decimal } from "decimal.js";

import { AppError } from "../../shared/http/problem.ts";
import { Money, roundMoney } from "../../shared/money/money.ts";
import type { Settings, Suggestion, UpdateSettings } from "./schemas.ts";

const DAY_MS = 86_400_000;
const MONEY_LIMIT = new Money("10000000000");
const MIN_ESTIMATE = new Money("0.01");
const MAX_ESTIMATE = new Money("10000.00");

const utcDay = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const isoDay = (time: number): string => new Date(time).toISOString().slice(0, 10);
const firstOf = (day: string): string => `${day.slice(0, 8)}01`;
const daysIn = (from: string, to: string): number => (utcDay(to) - utcDay(from)) / DAY_MS + 1;
const monthsBefore = (first: string, months: number): string => {
  const [year = 0, month = 0] = first.split("-").map(Number);
  return isoDay(Date.UTC(year, month - 1 - months, 1));
};

/** Fits `NUMERIC(12,2)` without rounding: at most two decimal places, under ten billion. */
export const checkMoney = (field: string, value: string): string => {
  const amount = new Money(value);
  if (amount.decimalPlaces() > 2 || amount.abs().gte(MONEY_LIMIT)) {
    throw AppError.invalid(field, "must have at most two decimal places and be under 10000000000");
  }
  return value;
};

/** N3: above 0 and at most 100, two decimal places at most, never rounded. */
const checkTargetPct = (pct: string): string => {
  const percent = new Money(pct);
  if (percent.lte(0) || percent.gt(100)) {
    throw AppError.invalid("savings_target_pct", "must be greater than 0 and at most 100");
  }
  return checkMoney("savings_target_pct", pct);
};

/** SOL-164 R-V: the Diário previsto per day, 0.01 to 10000.00, cents at most. */
const isEstimate = (value: Decimal): boolean =>
  value.gte(MIN_ESTIMATE) && value.lte(MAX_ESTIMATE) && value.decimalPlaces() <= 2;

const checkEstimate = (value: string): string => {
  if (!isEstimate(new Money(value))) {
    throw AppError.invalid("daily_estimate", "must be from 0.01 to 10000.00 with at most two decimal places");
  }
  return value;
};

/** R-S1, R-S3: the 3 calendar months before today's, from the opening date; none under 28 days. */
export const suggestionWindow = (today: string, opening: string): [string, string] | undefined => {
  const month = firstOf(today);
  const threeMonthsBack = monthsBefore(month, 3);
  const from = threeMonthsBack > opening ? threeMonthsBack : opening;
  const to = isoDay(utcDay(month) - DAY_MS);
  return daysIn(from, to) >= 28 ? [from, to] : undefined;
};

/** R-S2..R-S4: the window's cash Diário per day, half-even; none when it could not be saved. */
export const suggest = (total: string, from: string, to: string): Suggestion | null => {
  const amount = roundMoney(new Money(total).div(daysIn(from, to)));
  return isEstimate(amount) ? { amount: amount.toFixed(2), from, to } : null;
};

/** The thermometer's lower bounds, strictly increasing; the error names the upper of the first pair out of order. */
export const checkTiers = (red: string, zero: string, yellow: string, green: string): void => {
  const pairs = [
    [red, zero, "tier_zero"],
    [zero, yellow, "tier_yellow"],
    [yellow, green, "tier_green"],
  ] as const;
  for (const [lower, upper, field] of pairs) {
    if (new Money(lower).gte(upper)) throw AppError.invalid(field, "must be greater than the tier below it");
  }
};

const patchedMoney = (field: string, value: string | null | undefined, current: string): string =>
  value === null || value === undefined ? current : checkMoney(field, value);

/** `undefined` keeps the current value, `null` clears it. */
const patchedNullable = (
  value: string | null | undefined,
  current: string | null,
  check: (value: string) => string,
): string | null => {
  if (value === undefined) return current;
  return value === null ? null : check(value);
};

/** The settings after `patch`, checked as a whole, in the Rust server's order of checks. */
export const apply = (current: Settings, patch: UpdateSettings): Settings => {
  const dailyEstimate = patchedNullable(patch.daily_estimate, current.daily_estimate, checkEstimate);
  if (patch.daily_estimate_on === true && dailyEstimate === null) {
    throw AppError.invalid("daily_estimate_on", "needs a daily_estimate");
  }
  const next: Settings = {
    opening_balance: patchedMoney("opening_balance", patch.opening_balance, current.opening_balance),
    opening_date: patch.opening_date ?? current.opening_date,
    tier_red: patchedMoney("tier_red", patch.tier_red, current.tier_red),
    tier_zero: patchedMoney("tier_zero", patch.tier_zero, current.tier_zero),
    tier_yellow: patchedMoney("tier_yellow", patch.tier_yellow, current.tier_yellow),
    tier_green: patchedMoney("tier_green", patch.tier_green, current.tier_green),
    currency: patch.currency ?? current.currency,
    savings_target_pct: patchedNullable(patch.savings_target_pct, current.savings_target_pct, checkTargetPct),
    daily_estimate: dailyEstimate,
    daily_estimate_on: dailyEstimate !== null && (patch.daily_estimate_on ?? current.daily_estimate_on),
  };
  checkTiers(next.tier_red, next.tier_zero, next.tier_yellow, next.tier_green);
  return next;
};
