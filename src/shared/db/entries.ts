import { sql } from "drizzle-orm";

import { expectRow } from "../http/problem.ts";
import type { Executor } from "./client.ts";

/** D42, D55, SOL-137. Shared because transactions, bills and the faturas all write entries. */

/** SOL-137 */
export const MAX_ENTRIES = 50_000;

/** SOL-137: how many entries still fit; the caller holds the entry lock. */
export const entryRoom = async (db: Executor, userId: string): Promise<number> => {
  const { rows } = await db.execute<{ held: number }>(
    sql`SELECT count(*)::int AS held FROM transactions WHERE user_id = ${userId}`,
  );
  return Math.max(MAX_ENTRIES - expectRow(rows).held, 0);
};

/** D55, D56: `amounts` null books the month's own amount, else the bill's; a month already paid, another user's bill or a category no longer `bill` writes nothing. */
export const insertAutoPayments = async (
  db: Executor,
  userId: string,
  billIds: string[],
  dates: string[],
  amounts: (string | null)[],
): Promise<number> => {
  const { rowCount } = await db.execute(sql`
    INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id)
    SELECT b.user_id, d.date, COALESCE(d.amount, m.amount, b.amount), 'bill', b.category_id, b.id
    FROM UNNEST(${sql.param(billIds)}::uuid[], ${sql.param(dates)}::date[], ${sql.param(amounts)}::numeric[])
         AS d(bill_id, date, amount)
    JOIN recurring_bills b ON b.user_id = ${userId} AND b.id = d.bill_id
    JOIN categories c ON c.user_id = b.user_id AND c.id = b.category_id AND c.kind = 'bill'
    LEFT JOIN bill_months m ON m.user_id = b.user_id AND m.bill_id = b.id
         AND m.month = date_trunc('month', d.date)::date
    WHERE NOT COALESCE(m.skipped, false)
    ON CONFLICT DO NOTHING`);
  return rowCount ?? 0;
};
