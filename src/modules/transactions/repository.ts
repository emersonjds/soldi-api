import { and, eq, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { transactions } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import type { CategoryKind } from "../categories/schemas.ts";
import type { CreateTransaction, RepeatEvery, Transaction } from "./schemas.ts";

type Row = {
  id: string;
  date: string;
  amount: string;
  kind: CategoryKind;
  note: string | null;
  recurring_bill_id: string | null;
  cofrinho_id: string | null;
  card_id: string | null;
  category_id: string;
  category_name: string;
  category_kind: CategoryKind;
  category_icon: string;
  category_color: string;
  category_parent_id: string | null;
  category_is_savings: boolean;
  category_is_card_group: boolean;
  category_target: string | null;
  category_deadline: string | null;
  series_id: string | null;
  series_position: number;
  series_total: number;
  series_last_date: string | null;
  series_every: RepeatEvery | null;
  series_open: boolean;
};

const toTransaction = (row: Row): Transaction => ({
  id: row.id,
  date: row.date,
  amount: row.amount,
  kind: row.kind,
  note: row.note,
  recurring_bill_id: row.recurring_bill_id,
  cofrinho_id: row.cofrinho_id,
  card_id: row.card_id,
  series:
    row.series_id === null || row.series_last_date === null
      ? null
      : {
          id: row.series_id,
          position: row.series_position,
          total: row.series_total,
          last_date: row.series_last_date,
          every: row.series_every ?? "month",
          open_ended: row.series_open,
        },
  category: {
    id: row.category_id,
    name: row.category_name,
    kind: row.category_kind,
    icon: row.category_icon,
    color: row.category_color,
    parent_id: row.category_parent_id,
    is_savings: row.category_is_savings,
    is_card_group: row.category_is_card_group,
    target: row.category_target,
    deadline: row.category_deadline,
  },
});

const selectEntries = sql`
  SELECT t.id, t.date::text AS date, t.amount::text AS amount, t.kind, t.note,
         t.recurring_bill_id, t.cofrinho_id, t.card_id,
         c.id AS category_id, c.name AS category_name, c.kind AS category_kind, c.icon AS category_icon,
         c.color AS category_color, c.parent_id AS category_parent_id, c.is_savings AS category_is_savings,
         c.is_card_group AS category_is_card_group, c.target::text AS category_target,
         c.deadline::text AS category_deadline, t.series_id,
         (s.position + t.series_offset)::int AS series_position, (s.total + t.series_offset)::int AS series_total,
         s.last_date::text AS series_last_date, t.series_every, t.series_open
  FROM transactions t JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
  LEFT JOIN LATERAL (
    SELECT count(*) AS total, max(m.date) AS last_date,
           count(*) FILTER (WHERE (m.date, m.id) <= (t.date, t.id)) AS position
    FROM transactions m WHERE m.user_id = t.user_id AND m.series_id = t.series_id
  ) s ON true`;

/** Entries dated `from` to `to`, of one category when given, newest date first, then newest entry first. */
export const listEntries = async (
  db: Executor,
  userId: string,
  from: string,
  to: string,
  categoryId: string | null,
): Promise<Transaction[]> => {
  const { rows } = await db.execute<Row>(sql`${selectEntries}
    WHERE t.user_id = ${userId} AND t.date BETWEEN ${from} AND ${to}
      AND (${categoryId}::uuid IS NULL OR t.category_id = ${categoryId}::uuid)
    ORDER BY t.date DESC, t.created_at DESC, t.id DESC`);
  return rows.map(toTransaction);
};

export const findEntry = async (db: Executor, userId: string, id: string): Promise<Transaction | undefined> => {
  const { rows } = await db.execute<Row>(sql`${selectEntries} WHERE t.user_id = ${userId} AND t.id = ${id}`);
  const [row] = rows;
  return row === undefined ? undefined : toTransaction(row);
};

export const insertEntry = async (db: Executor, userId: string, input: CreateTransaction): Promise<string> => {
  const rows = await db
    .insert(transactions)
    .values({
      userId,
      date: input.date,
      amount: input.amount,
      kind: input.kind,
      categoryId: input.category_id,
      note: input.note ?? null,
      cardId: input.card_id ?? null,
    })
    .returning({ id: transactions.id });
  return expectRow(rows).id;
};

/** False when the user has no entry with this id. */
export const updateEntry = async (
  db: Executor,
  userId: string,
  id: string,
  input: CreateTransaction,
): Promise<boolean> => {
  const rows = await db
    .update(transactions)
    .set({
      date: input.date,
      amount: input.amount,
      kind: input.kind,
      categoryId: input.category_id,
      note: input.note ?? null,
      cardId: input.card_id ?? null,
      updatedAt: sql`now()`,
    })
    .where(and(eq(transactions.userId, userId), eq(transactions.id, id)))
    .returning({ id: transactions.id });
  return rows.length === 1;
};

export const deleteEntry = async (db: Executor, userId: string, id: string): Promise<void> => {
  await db.delete(transactions).where(and(eq(transactions.userId, userId), eq(transactions.id, id)));
};

/** SOL-102: whether the entry is a deposit into or a resgate from an archived cofrinho. */
export const movesArchivedCofrinho = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ archived: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM transactions t
      LEFT JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      LEFT JOIN categories w ON w.user_id = t.user_id AND w.id = t.cofrinho_id
      WHERE t.user_id = ${userId} AND t.id = ${id}
        AND ((t.kind = 'bill' AND c.archived_at IS NOT NULL AND p.is_savings AND p.kind = 'bill')
             OR w.archived_at IS NOT NULL)) AS archived`);
  return expectRow(rows).archived;
};

/** Serializes every write to one series until the transaction ends; taken before any row lock. */
export const lockSeries = async (db: Executor, seriesId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${seriesId}::text, 0))`);
};

const inPeriod = (period: [string, string] | null) =>
  period === null ? sql`true` : sql`date BETWEEN ${period[0]} AND ${period[1]}`;

/** SOL-30: the user's entries dated in `period`; every date when `null`. */
export const countPeriod = async (db: Executor, userId: string, period: [string, string] | null): Promise<number> => {
  const { rows } = await db.execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM transactions WHERE user_id = ${userId} AND ${inPeriod(period)}`,
  );
  return expectRow(rows).count;
};

/** SOL-67: the series with members dated in `period`, in lock order. */
export const periodSeries = async (
  db: Executor,
  userId: string,
  period: [string, string] | null,
): Promise<string[]> => {
  const { rows } = await db.execute<{ series_id: string }>(sql`
    SELECT DISTINCT series_id FROM transactions
    WHERE user_id = ${userId} AND series_id IS NOT NULL AND ${inPeriod(period)} ORDER BY 1`);
  return rows.map((row) => row.series_id);
};

/** SOL-30: deletes the user's entries dated in `period`, every date when `null`. */
export const deletePeriod = async (db: Executor, userId: string, period: [string, string] | null): Promise<number> => {
  const { rowCount } = await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND ${inPeriod(period)}`,
  );
  return rowCount ?? 0;
};

/** `bills::repo::find_card`: one of the user's unarchived cards. */
export const cardIsLive = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ live: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM recurring_bills
      WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL AND closing_day IS NOT NULL) AS live`);
  return expectRow(rows).live;
};

/** `bills::repo::find_any_card`: the user's card, archived or not. */
export const findAnyCard = async (
  db: Executor,
  userId: string,
  id: string,
): Promise<{ closing_day: number; due_day: number } | undefined> => {
  const { rows } = await db.execute<{ closing_day: number; due_day: number }>(sql`
    SELECT closing_day, due_day FROM recurring_bills
    WHERE user_id = ${userId} AND id = ${id} AND closing_day IS NOT NULL`);
  return rows[0];
};

/** `bills::repo::paid_in`: whether the bill has a payment dated in one of `months` (each a month's first day). */
export const paidIn = async (db: Executor, userId: string, id: string, months: string[]): Promise<boolean> => {
  const { rows } = await db.execute<{ paid: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM transactions
      WHERE user_id = ${userId} AND recurring_bill_id = ${id}
        AND date_trunc('month', date)::date = ANY(${sql.param(months)}::date[])) AS paid`);
  return expectRow(rows).paid;
};
