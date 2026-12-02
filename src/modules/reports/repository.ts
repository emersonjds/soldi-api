import { and, between, eq, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { monthNotes as monthNotesTable } from "../../shared/db/schema.ts";
import type { CategorySum, MonthSaving } from "./domain.ts";

/**
 * Totals by month, category, entry kind, card and the flags `flow` reads, for the entries dated `from` to `to`; every
 * other cut is the rule (D54).
 */
export const categorySums = async (db: Executor, userId: string, from: string, to: string): Promise<CategorySum[]> => {
  const { rows } = await db.execute<CategorySum>(sql`
    SELECT c.id AS category_id, c.name, c.icon, c.color, t.kind,
           date_trunc('month', t.date::timestamp)::date::text AS month,
           SUM(t.amount)::text AS amount, c.parent_id,
           COALESCE(p.name, c.name) AS group_name, COALESCE(p.icon, c.icon) AS group_icon,
           COALESCE(p.color, c.color) AS group_color, COALESCE(p.kind, c.kind) AS group_kind,
           t.card_id, card.name AS card_name,
           (c.is_savings OR COALESCE(p.is_savings, false)) AS savings,
           t.cofrinho_id IS NOT NULL AS cofrinho,
           b.closing_day IS NOT NULL AS fatura_payment
    FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    LEFT JOIN recurring_bills b ON b.user_id = t.user_id AND b.id = t.recurring_bill_id
    LEFT JOIN recurring_bills card ON card.user_id = t.user_id AND card.id = t.card_id
    WHERE t.user_id = ${userId} AND t.date BETWEEN ${from}::date AND ${to}::date
    GROUP BY c.id, p.id, date_trunc('month', t.date::timestamp), t.kind, t.card_id, card.name,
             t.cofrinho_id IS NOT NULL, b.closing_day IS NOT NULL`);
  return rows;
};

/**
 * Each month's income without resgates, its deposits (bills under `Economia`, itself or a cofrinho) and its resgates,
 * for the entries dated `from` to `to`; months without entries are absent.
 */
export const savingsByMonth = async (
  db: Executor,
  userId: string,
  from: string,
  to: string,
): Promise<MonthSaving[]> => {
  const { rows } = await db.execute<MonthSaving>(sql`
    SELECT date_trunc('month', t.date::timestamp)::date::text AS month,
           COALESCE(SUM(t.amount) FILTER (WHERE t.kind = 'income' AND t.cofrinho_id IS NULL
               AND NOT (c.is_savings OR COALESCE(p.is_savings, false))), 0)::text AS income,
           COALESCE(SUM(t.amount) FILTER (WHERE t.kind = 'bill' AND (c.is_savings
               OR COALESCE(p.is_savings, false) OR t.cofrinho_id IS NOT NULL)), 0)::text AS deposited,
           COALESCE(SUM(t.amount) FILTER (WHERE t.kind <> 'bill' AND (t.cofrinho_id IS NOT NULL
               OR (t.kind = 'income' AND (c.is_savings OR COALESCE(p.is_savings, false))))), 0)::text AS withdrawn
    FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    LEFT JOIN recurring_bills b ON b.user_id = t.user_id AND b.id = t.recurring_bill_id
    WHERE t.user_id = ${userId} AND t.date BETWEEN ${from}::date AND ${to}::date AND b.closing_day IS NULL
    GROUP BY 1`);
  return rows;
};

/** The user's month notes for the months `from` to `to`, by first day. */
export const monthNotes = (db: Executor, userId: string, from: string, to: string) =>
  db
    .select({ month: monthNotesTable.month, note: monthNotesTable.note })
    .from(monthNotesTable)
    .where(and(eq(monthNotesTable.userId, userId), between(monthNotesTable.month, from, to)));
