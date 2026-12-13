import { sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import type { MonthBill } from "../months/service.ts";
import type { RepeatEvery } from "../transactions/schemas.ts";
import type { Balance } from "./domain.ts";
import type { NextContribution } from "./schemas.ts";

/** D58 */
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

type NextRow = {
  category_id: string;
  amount: string;
  date: string;
  day: number;
  every: RepeatEvery | null;
  until: string | null;
};

const savingsCategory = sql`c.kind = 'bill' AND (c.is_savings OR COALESCE(p.is_savings, false))`;

/** `day` is the series' first member's, so a series from the 31st stays on the 31st; an open series has no `until`. */
export const nextContributions = async (
  db: Executor,
  userId: string,
  today: string,
): Promise<Map<string, NextContribution>> => {
  const { rows } = await db.execute<NextRow>(sql`
    SELECT DISTINCT ON (t.category_id) t.category_id, t.amount::text AS amount, t.date::text AS date,
           EXTRACT(DAY FROM s.first_date)::int AS day, t.series_every AS every,
           CASE WHEN t.series_open THEN NULL ELSE s.last_date::text END AS until
    FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    CROSS JOIN LATERAL (
      SELECT min(m.date) AS first_date, max(m.date) AS last_date
      FROM transactions m WHERE m.user_id = t.user_id AND m.series_id = t.series_id
    ) s
    WHERE t.user_id = ${userId} AND t.series_id IS NOT NULL AND t.date > ${today} AND ${savingsCategory}
    ORDER BY t.category_id, t.date, t.created_at, t.id`);
  return new Map(
    rows.map((row) => [
      row.category_id,
      { amount: row.amount, day: row.day, every: row.every ?? "month", date: row.date, until: row.until },
    ]),
  );
};

export type SavingsBill = MonthBill & { category_id: string };

/** Active contas fixas whose category is a cofrinho. */
export const savingsBills = async (db: Executor, userId: string): Promise<SavingsBill[]> => {
  const { rows } = await db.execute<SavingsBill>(sql`
    SELECT b.id, b.name, c.icon, c.color, b.amount::text AS amount, b.due_day, b.closing_day,
           b.active_since::text AS active_since, b.last_month::text AS last_month, b.installments, b.variable,
           b.category_id
    FROM recurring_bills b JOIN categories c ON c.user_id = b.user_id AND c.id = b.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    WHERE b.user_id = ${userId} AND b.archived_at IS NULL AND b.closing_day IS NULL AND ${savingsCategory}`);
  return rows;
};
