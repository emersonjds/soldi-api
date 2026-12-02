import { Decimal } from "decimal.js";

/** D7: money rounds half to even. */
export const Money = Decimal.clone({ rounding: Decimal.ROUND_HALF_EVEN });

/** A decimal string `rust_decimal` parses: optional sign, digits, optional fraction; no exponent. */
export const isDecimal = (text: string): boolean => /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text);

export const roundMoney = (value: string | Decimal, places = 2): Decimal => new Money(value).toDecimalPlaces(places);
