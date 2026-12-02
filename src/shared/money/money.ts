import { Decimal } from "decimal.js";

import { AppError } from "../http/problem.ts";

/** D7: money rounds half to even. */
export const Money = Decimal.clone({ rounding: Decimal.ROUND_HALF_EVEN });

/** A decimal string `rust_decimal` parses: optional sign, digits, optional fraction; no exponent. */
export const isDecimal = (text: string): boolean => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text);

export const roundMoney = (value: string | Decimal, places = 2): Decimal => new Money(value).toDecimalPlaces(places);

/** Entradas (resgates out), Gastos and Guardado (deposits − resgates) of a month (D54). */
export type Spending = { income: Decimal; spent: Decimal; saved: Decimal };

/** `Spending::totals`, as `soldi_types::money` serializes it. */
export const totals = ({ income, spent, saved }: Spending) => ({
  income: income.toFixed(2),
  spent: spent.toFixed(2),
  saved: saved.toFixed(2),
  performance: income.minus(spent).minus(saved).toFixed(2),
});

/** `part` as a percentage of `whole` with one decimal, half to even; none when `whole` is 0. */
export const percent = (part: Decimal, whole: Decimal): string | null => {
  if (whole.isZero()) return null;
  const rounded = new Money(part).times(100).div(whole).toDecimalPlaces(1);
  // rust_decimal drops the sign of a zero (`Decimal::from_parts`); decimal.js would print "-0.0".
  return (rounded.isZero() ? rounded.abs() : rounded).toFixed(1);
};

const MONEY_LIMIT = new Money("10000000000");

/** A `NUMERIC(12,2)` amount: at most two decimal places and under 10^10 either way. */
export const checkMoney = (field: string, value: string): string => {
  const amount = new Money(value);
  if (amount.decimalPlaces() > 2 || amount.abs().gte(MONEY_LIMIT)) {
    throw AppError.invalid(field, "must have at most two decimal places and be under 10000000000");
  }
  return value;
};
