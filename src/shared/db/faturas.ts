import { Decimal } from "decimal.js";

import { addMonths, dueDate, faturaDue, firstOf } from "../calendar/calendar.ts";
import { Money } from "../money/money.ts";

/** D28, D30a, SOL-295. Shared because transactions and bills run it, and months imports transactions. */

type Card = { id: string; due_day: number; closing_day: number | null };

type CardSum = { date: string; card_id: string | null; amount: string };

/** `month` is the first day of the paid month, `date` the day the money moves (SOL-290). */
export type Payment = { bill_id: string; transaction_id: string; amount: string; date: string; month: string };

export type BillMonth = { bill_id: string; month: string; amount: string | null; skipped: boolean };

/** `bill id|first day of the month` (D56). */
export type BillMonths = Map<string, BillMonth>;

/** `card id|first day of the due month` (D28). */
export type Faturas = Map<string, Decimal>;

export const monthKey = (billId: string, month: string): string => `${billId}|${month}`;

export const zeroOr = (sums: Map<string, Decimal>, key: string): Decimal => sums.get(key) ?? new Money(0);

export const billMonths = (rows: BillMonth[]): BillMonths =>
  new Map(rows.map((row) => [monthKey(row.bill_id, row.month), row]));

/** The earliest spend a fatura due on or after `opening` can hold (D28). */
export const cardsFrom = (opening: string): string => addMonths(firstOf(opening), -2);

/** D28: each card's fatura by card and due month. A part paid one carries its rest (D30a), an unpaid past or skipped one its whole total (SOL-295); a `full` month carries nothing. */
export const faturas = (
  cards: Card[],
  sums: CardSum[],
  payments: Payment[],
  overrides: BillMonths,
  opening: string,
  today: string,
  full: (key: string) => boolean = () => false,
): Faturas => {
  const paid: Faturas = new Map();
  for (const payment of payments) {
    const key = monthKey(payment.bill_id, payment.month);
    paid.set(key, zeroOr(paid, key).plus(payment.amount));
  }
  const rest = (key: string, due: string, total: Decimal): Decimal => {
    if (full(key)) return new Money(0);
    const paidAmount = paid.get(key);
    if (paidAmount !== undefined) return Decimal.max(total.minus(paidAmount), 0);
    const closed = due < today || overrides.get(key)?.skipped === true;
    return due >= opening && closed ? total : new Money(0);
  };
  const found: Faturas = new Map();
  for (const { id, due_day: dueDay, closing_day: closingDay } of cards) {
    if (closingDay === null) continue;
    const months: string[] = [];
    for (const sum of sums) {
      if (sum.card_id !== id) continue;
      const month = firstOf(faturaDue(sum.date, closingDay, dueDay));
      months.push(month);
      found.set(monthKey(id, month), zeroOr(found, monthKey(id, month)).plus(sum.amount));
    }
    const [first, ...later] = months.sort();
    if (first === undefined) continue;
    const last = later.at(-1) ?? first;
    let carried: Decimal = new Money(0);
    for (let month = first; month <= last || carried.gt(0); month = addMonths(month, 1)) {
      const key = monthKey(id, month);
      const total = zeroOr(found, key).plus(carried);
      found.set(key, total);
      carried = rest(key, dueDate(month, dueDay), total);
    }
  }
  return found;
};
