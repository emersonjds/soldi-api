import { Decimal } from "decimal.js";
import { sql } from "drizzle-orm";

import { addMonths, dueDate, faturaDue, firstOf, monthOf, utcDay, yearOf } from "../calendar/calendar.ts";
import { Money } from "../money/money.ts";
import { paidMonth } from "./cards.ts";
import type { Executor } from "./client.ts";
import { entryRoom, insertAutoPayments } from "./entries.ts";
import { lockEntries } from "./locks.ts";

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

export type CardLedger = { cards: Card[]; sums: CardSum[]; payments: Payment[]; overrides: BillMonths };

const totalsOf = (
  { cards, sums, payments, overrides }: CardLedger,
  opening: string,
  today: string,
  full?: (key: string) => boolean,
): Faturas => faturas(cards, sums, payments, overrides, opening, today, full);

/** The cards in `ids`, or every card, archived too (D28), with what their faturas from `opening` on hold. */
export const cardLedger = async (
  db: Executor,
  userId: string,
  ids: string[] | null,
  opening: string,
): Promise<CardLedger> => {
  const { rows: cards } = await db.execute<Card>(sql`
    SELECT id, due_day, closing_day FROM recurring_bills
    WHERE user_id = ${userId} AND closing_day IS NOT NULL
      AND (${ids === null} OR id = ANY(${sql.param(ids ?? [])}::uuid[]))`);
  if (cards.length === 0) return { cards, sums: [], payments: [], overrides: new Map() };
  const cardIds = sql.param(cards.map((card) => card.id));
  const from = firstOf(opening);
  const { rows: sums } = await db.execute<CardSum>(sql`
    SELECT date::text AS date, card_id, SUM(amount)::text AS amount FROM transactions
    WHERE user_id = ${userId} AND card_id = ANY(${cardIds}::uuid[]) AND date >= ${cardsFrom(opening)}::date
    GROUP BY date, card_id`);
  const { rows: payments } = await db.execute<Payment>(sql`
    SELECT recurring_bill_id AS bill_id, id AS transaction_id, amount::text AS amount, date::text AS date,
           ${paidMonth}::text AS month
    FROM transactions
    WHERE user_id = ${userId} AND recurring_bill_id = ANY(${cardIds}::uuid[]) AND ${paidMonth} >= ${from}::date`);
  const { rows: months } = await db.execute<BillMonth>(sql`
    SELECT bill_id, month::text AS month, amount::text AS amount, skipped FROM bill_months
    WHERE user_id = ${userId} AND bill_id = ANY(${cardIds}::uuid[]) AND month >= ${from}::date`);
  return { cards, sums, payments, overrides: billMonths(months) };
};

/** SOL-295 R2: each card's unpaid faturas due in `(after, today]`, `after` by card id. They settle together, so none carries into another. */
export const settledFaturas = (
  ledger: CardLedger,
  after: ReadonlyMap<string, string>,
  opening: string,
  today: string,
): { cardId: string; date: string; amount: string }[] => {
  const { cards, payments, overrides } = ledger;
  const paid = new Set(payments.map((payment) => monthKey(payment.bill_id, payment.month)));
  const settling = new Map<string, { cardId: string; date: string }>();
  for (const { id, due_day: dueDay } of cards) {
    const watermark = after.get(id);
    if (watermark === undefined) continue;
    for (let month = firstOf(watermark); month <= today; month = addMonths(month, 1)) {
      const key = monthKey(id, month);
      const due = dueDate(month, dueDay);
      const inWindow = watermark < due && due <= today && due >= opening;
      if (inWindow && !paid.has(key) && overrides.get(key)?.skipped !== true) {
        settling.set(key, { cardId: id, date: due });
      }
    }
  }
  const totals = totalsOf(ledger, opening, today, (key) => settling.has(key));
  return [...settling].flatMap(([key, { cardId, date }]) => {
    const total = zeroOr(totals, key);
    return total.gt(0) ? [{ cardId, date, amount: total.toFixed(2) }] : [];
  });
};

/** `was` is the total before the write. */
type OpenMonth = {
  key: string;
  cardId: string;
  date: string;
  payment: Payment | undefined;
  was: Decimal;
  inFull: boolean;
};

const byKey = (payments: Payment[]): Map<string, Payment> =>
  new Map(payments.map((payment) => [monthKey(payment.bill_id, payment.month), payment]));

/** SOL-295 R3, R4: the months a write left with their own payment. In full: paid at their total before, or put behind `today` by a new due day. */
const untouchedMonths = (before: CardLedger, after: CardLedger, opening: string, today: string): OpenMonth[] => {
  const totals = totalsOf(before, opening, today);
  const dueDays = new Map(before.cards.map((card) => [card.id, card.due_day]));
  const paidBefore = byKey(before.payments);
  const paidAfter = byKey(after.payments);
  const keys = [...totals.keys(), ...totalsOf(after, opening, today).keys()];
  const months = [...new Set(keys.map((key) => key.slice(key.indexOf("|") + 1)))];
  return after.cards.flatMap(({ id, due_day: dueDay }) =>
    months.flatMap((month) => {
      const key = monthKey(id, month);
      const date = dueDate(month, dueDay);
      const old = paidBefore.get(key);
      const payment = paidAfter.get(key);
      const untouched = old?.transaction_id === payment?.transaction_id && old?.amount === payment?.amount;
      const settled = opening <= date && date <= today && before.overrides.get(key)?.skipped !== true;
      const wasPending = old === undefined && dueDate(month, dueDays.get(id) ?? dueDay) > today;
      const was = zeroOr(totals, key);
      const inFull = wasPending || was.eq(old?.amount ?? 0);
      const follows = payment !== undefined || (inFull && settled);
      return untouched && follows ? [{ key, cardId: id, date, payment, was, inFull }] : [];
    }),
  );
};

/** SOL-295 R3: a payment whose fatura is now zero goes. */
const setPayments = async (db: Executor, userId: string, ids: string[], amounts: string[]): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions t USING UNNEST(${sql.param(ids)}::uuid[], ${sql.param(amounts)}::numeric[]) AS p(id, amount)
    WHERE t.user_id = ${userId} AND t.id = p.id AND p.amount = 0`);
  await db.execute(sql`
    UPDATE transactions t SET amount = p.amount, updated_at = now()
    FROM UNNEST(${sql.param(ids)}::uuid[], ${sql.param(amounts)}::numeric[]) AS p(id, amount)
    WHERE t.user_id = ${userId} AND t.id = p.id AND p.amount > 0`);
};

const dropSkips = async (db: Executor, userId: string, months: BillMonth[]): Promise<void> => {
  await db.execute(sql`
    DELETE FROM bill_months b
    USING UNNEST(${sql.param(months.map((month) => month.bill_id))}::uuid[],
                 ${sql.param(months.map((month) => month.month))}::date[]) AS s(bill_id, month)
    WHERE b.user_id = ${userId} AND b.bill_id = s.bill_id AND b.month = s.month`);
};

const changesDays = (before: CardLedger, after: CardLedger): boolean => {
  const old = new Map(before.cards.map((card) => [card.id, card]));
  return after.cards.some(
    ({ id, due_day: dueDay, closing_day: closingDay }) =>
      old.get(id)?.due_day !== dueDay || old.get(id)?.closing_day !== closingDay,
  );
};

/** SOL-295 R10: what the faturas due by `today` on any of `dueDays` leave unpaid for the next one. One due today and unpaid counts: it carries tomorrow. */
const carriedPast = (
  ledger: CardLedger,
  dueDays: number[],
  opening: string,
  today: string,
  full?: (key: string) => boolean,
): Decimal => {
  const thisMonth = firstOf(today);
  const next = dueDays.every((dueDay) => dueDate(thisMonth, dueDay) > today) ? thisMonth : addMonths(thisMonth, 1);
  const tomorrow = utcDay(yearOf(today), monthOf(today), Number(today.slice(8)) + 1);
  const totals = totalsOf(ledger, opening, tomorrow, full);
  const purchases = totalsOf(ledger, opening, tomorrow, () => true);
  return ledger.cards.reduce((sum, { id }) => {
    const key = monthKey(id, next);
    return sum.plus(zeroOr(totals, key)).minus(zeroOr(purchases, key));
  }, new Money(0));
};

/** SOL-295 R10: what new card days leave on each month in full. The due ones take their total, less what `unpaid` would charge again; `held` less that fills the later ones, oldest first. */
const regrouped = (full: OpenMonth[], totals: Faturas, today: string, held: Decimal, unpaid: Decimal): Faturas => {
  const amounts: Faturas = new Map(totals);
  const due = full.filter(({ date }) => date <= today);
  const charged = due.reduce((sum, { key }) => sum.plus(zeroOr(totals, key)), new Money(0));
  let spared = Decimal.max(Decimal.min(unpaid, charged.minus(held)), 0);
  let pool = held;
  for (const { key, date, payment } of full.toSorted((left, right) => left.date.localeCompare(right.date))) {
    const total = zeroOr(totals, key);
    const growth = Decimal.max(total.minus(payment?.amount ?? 0), 0);
    const kept = date <= today ? Decimal.min(growth, spared) : new Money(0);
    const amount = date <= today ? total.minus(kept) : Decimal.min(total, Decimal.max(pool, 0));
    amounts.set(key, amount);
    spared = spared.minus(kept);
    pool = pool.minus(amount);
  }
  return amounts;
};

/** D42: past the ceiling the latest months stay unbooked and carry. */
export const follow = async (
  db: Executor,
  userId: string,
  before: CardLedger,
  after: CardLedger,
  opening: string,
  today: string,
): Promise<void> => {
  const months = untouchedMonths(before, after, opening, today);
  const full = months.filter(({ inFull }) => inFull);
  const inFull = new Set(full.map(({ key }) => key));
  const wanted = totalsOf(after, opening, today, (key) => inFull.has(key));
  const unbooked = full
    .filter(({ key, payment }) => payment === undefined && zeroOr(wanted, key).gt(0))
    .sort((left, right) => left.date.localeCompare(right.date));
  const booked = unbooked.length === 0 ? [] : unbooked.slice(0, await entryRoom(db, userId));
  const paid = full.flatMap(({ key, payment }) => (payment === undefined ? [] : [{ key, payment }]));
  const settled = new Set([...paid, ...booked].map(({ key }) => key));
  const totals = totalsOf(after, opening, today, (key) => settled.has(key));
  const regroups = changesDays(before, after);
  const above = months.flatMap(({ key, payment, was, inFull: follows }) => {
    if (follows || payment === undefined) return [];
    const total = zeroOr(totals, key);
    const shrank = total.lt(was) && total.lt(payment.amount) && (regroups || was.gt(payment.amount));
    return shrank ? [{ key, payment }] : [];
  });
  let followed = totals;
  if (regroups) {
    const kept = full.filter(({ key }) => settled.has(key));
    const freed = above.map(({ key, payment }) => new Money(payment.amount).minus(zeroOr(totals, key)));
    const held = [...kept.map(({ was }) => was), ...freed].reduce((sum, amount) => sum.plus(amount), new Money(0));
    const dueDays = after.cards.map((card) => card.due_day);
    const allDueDays = [...before.cards.map((card) => card.due_day), ...dueDays];
    const unpaid = carriedPast(before, allDueDays, opening, today).minus(
      carriedPast(after, dueDays, opening, today, (key) => settled.has(key)),
    );
    followed = regrouped(kept, totals, today, held, unpaid);
  }
  const moved = [...paid, ...above].filter(({ key, payment }) => !zeroOr(followed, key).eq(payment.amount));
  if (moved.length > 0) {
    const ids = moved.map(({ payment }) => payment.transaction_id);
    const amounts = moved.map(({ key }) => zeroOr(followed, key).toFixed(2));
    await setPayments(db, userId, ids, amounts);
  }
  const charged = booked.filter(({ key }) => zeroOr(followed, key).gt(0));
  if (charged.length > 0) {
    await insertAutoPayments(
      db,
      userId,
      charged.map(({ cardId }) => cardId),
      charged.map(({ date }) => date),
      charged.map(({ key }) => zeroOr(followed, key).toFixed(2)),
    );
  }
  const carries = full.some(
    ({ key, date }) => settled.has(key) && date <= today && zeroOr(followed, key).lt(zeroOr(totals, key)),
  );
  const stale = [...after.overrides].flatMap(([key, month]) =>
    !carries && month.skipped && zeroOr(totals, key).isZero() ? [month] : [],
  );
  if (stale.length > 0) await dropSkips(db, userId, stale);
};

/** False for a conta. */
export const isEmptyFatura = async (
  db: Executor,
  userId: string,
  id: string,
  month: string,
  opening: string,
  today: string,
): Promise<boolean> => {
  const ledger = await cardLedger(db, userId, [id], opening);
  return ledger.cards.length > 0 && zeroOr(totalsOf(ledger, opening, today), monthKey(id, month)).isZero();
};

/** SOL-295 R3: `write` changes the faturas of the cards in `ids`, or of every card; each payment that equalled its total follows it. The caller holds the settings lock. */
export const keepPaidInFull = async <Result>(
  db: Executor,
  userId: string,
  ids: (string | null | undefined)[] | null,
  opening: string,
  today: string,
  write: () => Promise<Result>,
): Promise<Result> => {
  const cardIds = ids === null ? null : [...new Set(ids.filter((id) => id != null))];
  if (cardIds?.length === 0) return write();
  await lockEntries(db, userId);
  const before = await cardLedger(db, userId, cardIds, opening);
  if (before.cards.length === 0) return write();
  const result = await write();
  await follow(db, userId, before, await cardLedger(db, userId, cardIds, opening), opening, today);
  return result;
};
