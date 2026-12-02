import { Decimal } from "decimal.js";

import { AppError } from "../http/problem.ts";

/** D7: money rounds half to even. */
export const Money = Decimal.clone({ rounding: Decimal.ROUND_HALF_EVEN });

/** A decimal string `rust_decimal` parses: optional sign, digits, optional fraction; no exponent. */
export const isDecimal = (text: string): boolean => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text);

export const roundMoney = (value: string | Decimal, places = 2): Decimal => new Money(value).toDecimalPlaces(places);

const MONEY_LIMIT = new Money("10000000000");

/** A `NUMERIC(12,2)` amount: at most two decimal places and under 10^10 either way. */
export const checkMoney = (field: string, value: string): string => {
  const amount = new Money(value);
  if (amount.decimalPlaces() > 2 || amount.abs().gte(MONEY_LIMIT)) {
    throw AppError.invalid(field, "must have at most two decimal places and be under 10000000000");
  }
  return value;
};
