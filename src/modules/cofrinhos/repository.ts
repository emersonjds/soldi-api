import { sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import type { RepeatEvery } from "../transactions/schemas.ts";
import type { Balance } from "./domain.ts";
import type { NextContribution } from "./schemas.ts";

/** `Economia` and its active subcategories with their balances from `opening` to `today` (D58). */
export const balances = async (db: Executor, userId: string, opening: string, today: string): Promise<Balance[]> => {
  const { rows } = await db.execute<Balance>(sql`
    SELECT c.id AS category_id, c.name, c.icon, c.color, c.target::text AS target, c.deadline::text AS deadline,
           c.note, c.is_savings AS parent,
           (COALESCE((SELECT SUM(t.amount) FROM transactions t
                      WHERE t.user_id = ${userId} AND t.category_id = c.id
                        AND t.date BETWEEN ${opening} AND ${today}), 0)
            - COALESCE((SELECT SUM(t.amount) FROM transactions t
                        WHERE t.user_id = ${userId} AND t.cofrinho_id = c.id
                          AND t.date BETWEEN ${opening} AND ${today}), 0))::text AS balance
    FROM categories c LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    WHERE c.user_id = ${userId} AND c.kind = 'bill' AND c.archived_at IS NULL
      AND (c.is_savings OR COALESCE(p.is_savings, false))`);
  return rows;
};

type NextRow = { category_id: string; amount: string; date: string; day: number; every: RepeatEvery | null };

/** Per cofrinho, the earliest repeated entry dated after `today`, with its series' step. */
export const nextContributions = async (
  db: Executor,
  userId: string,
  today: string,
): Promise<Map<string, NextContribution>> => {
  const { rows } = await db.execute<NextRow>(sql`
    SELECT DISTINCT ON (t.category_id) t.category_id, t.amount::text AS amount, t.date::text AS date,
           EXTRACT(DAY FROM t.date)::int AS day, t.series_every AS every
    FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    WHERE t.user_id = ${userId} AND c.kind = 'bill' AND t.series_id IS NOT NULL AND t.date > ${today}
      AND (c.is_savings OR COALESCE(p.is_savings, false))
    ORDER BY t.category_id, t.date, t.created_at, t.id`);
  return new Map(
    rows.map((row) => [
      row.category_id,
      { amount: row.amount, day: row.day, every: row.every ?? "month", date: row.date },
    ]),
  );
};
