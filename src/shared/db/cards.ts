import { sql } from "drizzle-orm";

import { AppError, expectRow } from "../http/problem.ts";
import type { Executor } from "./client.ts";

/** D28. Shared because transactions checks cards and bills, which imports transactions, owns them. */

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

/** `months` are first days. */
export const paidIn = async (db: Executor, userId: string, id: string, months: string[]): Promise<boolean> => {
  const { rows } = await db.execute<{ paid: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM transactions
      WHERE user_id = ${userId} AND recurring_bill_id = ${id}
        AND ${paidMonth} = ANY(${sql.param(months)}::date[])) AS paid`);
  return expectRow(rows).paid;
};

export const faturaPaid = (): AppError => AppError.rule("fatura-paid", "This fatura is already paid.");
