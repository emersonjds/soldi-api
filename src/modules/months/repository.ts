import { sql } from "drizzle-orm";

import { paidMonth } from "../../shared/db/cards.ts";
import type { Executor } from "../../shared/db/client.ts";
import type { BillMonth, Payment } from "../../shared/db/faturas.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { byName, byText } from "../../shared/text/text.ts";
import type { DaySum, MonthBill } from "./domain.ts";

/** A card's spends from `cardsFrom` (D28). */
export const daySums = async (
  db: Executor,
  userId: string,
  from: string,
  to: string,
  cardsFrom: string,
): Promise<DaySum[]> => {
  const { rows } = await db.execute<DaySum>(sql`
    SELECT date::text AS date, kind, cofrinho_id IS NOT NULL AS withdrawn, card_id, SUM(amount)::text AS amount
    FROM transactions
    WHERE user_id = ${userId} AND date <= ${to}::date
      AND (date >= ${from}::date OR (card_id IS NOT NULL AND date >= ${cardsFrom}::date))
    GROUP BY date, kind, cofrinho_id IS NOT NULL, card_id`);
  return rows;
};

/** Stopped bills too (D35) and every card, archived too (D28). */
export const monthBills = async (db: Executor, userId: string): Promise<MonthBill[]> => {
  const { rows } = await db.execute<MonthBill>(sql`
    SELECT b.id, b.name, c.icon, c.color, b.amount::text AS amount, b.due_day, b.closing_day,
           b.active_since::text AS active_since, b.last_month::text AS last_month, b.installments, b.variable
    FROM recurring_bills b JOIN categories c ON c.user_id = b.user_id AND c.id = b.category_id
    WHERE b.user_id = ${userId} AND (b.archived_at IS NULL OR b.closing_day IS NOT NULL)
    ORDER BY b.due_day, lower(b.name), b.id`);
  return rows.sort(
    (left, right) => left.due_day - right.due_day || byName(left.name, right.name) || byText(left.id, right.id),
  );
};

/** SOL-290: by paid month. */
export const payments = async (db: Executor, userId: string, from: string, to: string): Promise<Payment[]> => {
  const { rows } = await db.execute<Payment>(sql`
    SELECT recurring_bill_id AS bill_id, id AS transaction_id, amount::text AS amount, date::text AS date,
           ${paidMonth}::text AS month
    FROM transactions
    WHERE user_id = ${userId} AND recurring_bill_id IS NOT NULL AND ${paidMonth} BETWEEN ${from}::date AND ${to}::date`);
  return rows;
};

/** D56 */
export const billMonthRows = async (db: Executor, userId: string, from: string, to: string): Promise<BillMonth[]> => {
  const { rows } = await db.execute<BillMonth>(sql`
    SELECT bill_id, month::text AS month, amount::text AS amount, skipped FROM bill_months
    WHERE user_id = ${userId} AND month BETWEEN ${from}::date AND ${to}::date`);
  return rows;
};

export const setNote = async (db: Executor, userId: string, month: string, note: string | null): Promise<void> => {
  await db.execute(
    note === null
      ? sql`DELETE FROM month_notes WHERE user_id = ${userId} AND month = ${month}::date`
      : sql`INSERT INTO month_notes (user_id, month, note) VALUES (${userId}, ${month}::date, ${note})
            ON CONFLICT (user_id, month) DO UPDATE SET note = EXCLUDED.note, updated_at = now()`,
  );
};

/** D54: deposits into Economia and its subcategories less resgates. */
export const saved = async (db: Executor, userId: string, from: string, to: string): Promise<string> => {
  const { rows } = await db.execute<{ saved: string }>(sql`
    SELECT COALESCE(SUM(CASE WHEN t.kind = 'bill' THEN t.amount ELSE -t.amount END), 0)::text AS saved
    FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
    LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    WHERE t.user_id = ${userId} AND t.date BETWEEN ${from} AND ${to}
      AND ((t.kind = 'bill' AND (c.is_savings OR COALESCE(p.is_savings, false)))
           OR t.cofrinho_id IS NOT NULL)`);
  return expectRow(rows).saved;
};
