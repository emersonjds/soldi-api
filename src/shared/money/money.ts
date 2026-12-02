import { Decimal } from "decimal.js";

/** D7: money rounds half to even. */
export const Money = Decimal.clone({ rounding: Decimal.ROUND_HALF_EVEN });

export const roundMoney = (value: string | Decimal, places = 2): Decimal => new Money(value).toDecimalPlaces(places);
