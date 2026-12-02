import { sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { expectRow } from "../../shared/http/problem.ts";

type CofrinhoDay = { cofrinho: string; date: string; amount: string };

/** D58: per cofrinho of the user, archived ones included, the net of its deposits and resgates on each day. */
export const cofrinhoDays = async (
  db: Executor,
  userId: string,
  opening: string,
  today: string,
): Promise<CofrinhoDay[]> => {
  const { rows } = await db.execute<CofrinhoDay>(sql`
    WITH cofrinhos AS (
      SELECT c.id FROM categories c
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      WHERE c.user_id = ${userId} AND c.kind = 'bill'
        AND (c.is_savings OR COALESCE(p.is_savings, false)))
    SELECT m.cofrinho, m.date::text AS date, SUM(m.amount)::text AS amount
    FROM (SELECT category_id AS cofrinho, date, amount FROM transactions
          WHERE user_id = ${userId} AND date BETWEEN ${opening} AND ${today}
            AND category_id IN (SELECT id FROM cofrinhos)
          UNION ALL
          SELECT cofrinho_id, date, -amount FROM transactions
          WHERE user_id = ${userId} AND date BETWEEN ${opening} AND ${today}
            AND cofrinho_id IN (SELECT id FROM cofrinhos)) m
    GROUP BY 1, 2`);
  return rows;
};

/** The cofrinho's deposits less its resgates from `opening` to `today`. */
export const balance = async (
  db: Executor,
  userId: string,
  id: string,
  opening: string,
  today: string,
): Promise<string> => {
  const { rows } = await db.execute<{ balance: string }>(sql`
    SELECT COALESCE(SUM(CASE WHEN category_id = ${id} THEN amount ELSE -amount END), 0)::text AS balance
    FROM transactions
    WHERE user_id = ${userId} AND (category_id = ${id} OR cofrinho_id = ${id})
      AND date BETWEEN ${opening} AND ${today}`);
  return expectRow(rows).balance;
};

/** An unarchived conta fixa that saves into the cofrinho now, or did once through one of its payments. */
export const hasBill = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ exists: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM recurring_bills b
      WHERE b.user_id = ${userId} AND b.archived_at IS NULL
        AND (b.category_id = ${id}
             OR EXISTS (SELECT 1 FROM transactions t
                        WHERE t.user_id = ${userId} AND t.recurring_bill_id = b.id
                          AND t.category_id = ${id}))) AS exists`);
  return expectRow(rows).exists;
};

export const deleteMovements = async (db: Executor, userId: string, id: string): Promise<void> => {
  await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND (category_id = ${id} OR cofrinho_id = ${id})`,
  );
};

/** `transactions::repo::lock_entries`, until the transactions slice is ported: one user's entry writes run one at a time. */
export const lockEntries = async (db: Executor, userId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('entries:' || ${userId}::text, 0))`);
};
