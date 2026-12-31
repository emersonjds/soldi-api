import { sql } from "drizzle-orm";

import { faturaDue, firstOf } from "../calendar/calendar.ts";
import { AppError, expectRow } from "../http/problem.ts";
import type { Executor } from "./client.ts";

/** D28, D30b. Shared because transactions checks cards and bills, which imports transactions, owns them. */

/** SOL-290: the first day of the month a payment settles; `transactions` must be the query's only table with these columns. */
export const paidMonth = sql`COALESCE(bill_month, date_trunc('month', date::timestamp)::date)`;

export const cardIsLive = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ live: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM recurring_bills
      WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL AND closing_day IS NOT NULL) AS live`);
  return expectRow(rows).live;
};

/** D35: null while it has no end; archived bills too. */
export const billLastMonth = async (db: Executor, userId: string, id: string): Promise<string | null> => {
  const { rows } = await db.execute<{ last_month: string | null }>(sql`
    SELECT last_month::text AS last_month FROM recurring_bills WHERE user_id = ${userId} AND id = ${id}`);
  return expectRow(rows).last_month;
};

export const billEnded = (): AppError => AppError.rule("bill-ended", "This bill ended before that month.");

const findAnyCard = async (
  db: Executor,
  userId: string,
  id: string,
): Promise<{ closing_day: number; due_day: number } | undefined> => {
  const { rows } = await db.execute<{ closing_day: number; due_day: number }>(sql`
    SELECT closing_day, due_day FROM recurring_bills
    WHERE user_id = ${userId} AND id = ${id} AND closing_day IS NOT NULL`);
  return rows[0];
};

const paidMonths = async (db: Executor, userId: string, id: string, months: string[]): Promise<Set<string>> => {
  const { rows } = await db.execute<{ month: string }>(sql`
    SELECT DISTINCT ${paidMonth}::text AS month FROM transactions
    WHERE user_id = ${userId} AND recurring_bill_id = ${id}
      AND ${paidMonth} = ANY(${sql.param(months)}::date[])`);
  return new Set(rows.map((row) => row.month));
};

/** `months` are first days. */
export const paidIn = async (db: Executor, userId: string, id: string, months: string[]): Promise<boolean> =>
  (await paidMonths(db, userId, id, months)).size > 0;

export const faturaPaid = (): AppError => AppError.rule("fatura-paid", "This fatura is already paid.");

/** The leading `dates`, up to the first whose fatura is paid. */
export const datesBeforePaidFatura = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<string[]> => {
  if (cardId == null) return dates;
  const card = await findAnyCard(db, userId, cardId);
  if (card === undefined) return dates;
  const months = dates.map((date) => firstOf(faturaDue(date, card.closing_day, card.due_day)));
  const paid = await paidMonths(db, userId, cardId, months);
  const firstPaid = months.findIndex((month) => paid.has(month));
  return firstPaid === -1 ? dates : dates.slice(0, firstPaid);
};

export const faturaIsPaid = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<boolean> => (await datesBeforePaidFatura(db, userId, cardId, dates)).length < dates.length;

export const checkFaturaOpen = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<void> => {
  if (await faturaIsPaid(db, userId, cardId, dates)) throw faturaPaid();
};
