import { and, eq, isNull, ne, sql } from "drizzle-orm";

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

/** Entries dated `from` to `to`, of one category and one card when given, newest date first, then newest entry first. */
export const listEntries = async (
  db: Executor,
  userId: string,
  from: string,
  to: string,
  categoryId: string | null,
  cardId: string | null,
): Promise<Transaction[]> => {
  const { rows } = await db.execute<Row>(sql`${selectEntries}
    WHERE t.user_id = ${userId} AND t.date BETWEEN ${from} AND ${to}
      AND (${categoryId}::uuid IS NULL OR t.category_id = ${categoryId}::uuid)
      AND (${cardId}::uuid IS NULL OR t.card_id = ${cardId}::uuid)
    ORDER BY t.date DESC, t.created_at DESC, t.id DESC`);
  return rows.map(toTransaction);
};

/** A cofrinho's entries and resgates, Economia's with its subcategories', newest date first, then newest entry first. */
export const movements = async (
  db: Executor,
  userId: string,
  cofrinhoId: string,
  limit: number,
): Promise<Transaction[]> => {
  const { rows } = await db.execute<Row>(sql`${selectEntries}
    CROSS JOIN (
      SELECT array_agg(k.id) AS ids FROM categories k
      WHERE k.user_id = ${userId} AND (k.id = ${cofrinhoId} OR k.parent_id = ${cofrinhoId})
    ) o
    WHERE t.user_id = ${userId} AND (t.category_id = ANY(o.ids) OR t.cofrinho_id = ANY(o.ids))
    ORDER BY t.date DESC, t.created_at DESC, t.id DESC
    LIMIT ${limit}`);
  return rows.map(toTransaction);
};

export const findEntry = async (db: Executor, userId: string, id: string): Promise<Transaction | undefined> => {
  const { rows } = await db.execute<Row>(sql`${selectEntries} WHERE t.user_id = ${userId} AND t.id = ${id}`);
  const [row] = rows;
  return row === undefined ? undefined : toTransaction(row);
};

export const insertEntry = async (
  db: Executor,
  userId: string,
  input: CreateTransaction,
  seriesId: string | null,
  every: RepeatEvery | null,
  billId: string | null = null,
  cofrinhoId: string | null = null,
): Promise<string> => {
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
      recurringBillId: billId,
      cofrinhoId,
      seriesId,
      seriesEvery: every,
      seriesOffset: (input.first_installment ?? 1) - 1,
      seriesOpen: input.open_ended === true,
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

/**
 * SOL-102: whether entry `id`, or with `seriesId` that series' members dated `from` on, is a deposit into or a resgate
 * from an archived cofrinho.
 */
export const movesArchivedCofrinho = async (
  db: Executor,
  userId: string,
  id: string,
  seriesId: string | null,
  from: string,
): Promise<boolean> => {
  const { rows } = await db.execute<{ archived: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM transactions t
      LEFT JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      LEFT JOIN categories w ON w.user_id = t.user_id AND w.id = t.cofrinho_id
      WHERE t.user_id = ${userId} AND (t.id = ${id} OR (t.series_id = ${seriesId}::uuid AND t.date >= ${from}::date))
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

/** R8: the entry becomes the bill's payment; false unless it is a standalone `bill` entry. */
export const linkBill = async (
  db: Executor,
  userId: string,
  id: string,
  billId: string,
  categoryId: string,
): Promise<boolean> => {
  const { rowCount } = await db.execute(sql`
    UPDATE transactions SET recurring_bill_id = ${billId}, category_id = ${categoryId}, updated_at = now()
    WHERE user_id = ${userId} AND id = ${id} AND recurring_bill_id IS NULL
      AND series_id IS NULL AND cofrinho_id IS NULL AND kind = 'bill'`);
  return rowCount === 1;
};

/** D44: what keeps a series from becoming one conta fixa: a member not a plain `bill` entry, or two members dated through `through` in one month. */
export const seriesBlockers = async (
  db: Executor,
  userId: string,
  seriesId: string,
  through: string,
): Promise<{ mixed: boolean; shared_month: boolean }> => {
  const { rows } = await db.execute<{ mixed: boolean; shared_month: boolean }>(sql`
    SELECT COALESCE(bool_or(kind <> 'bill' OR card_id IS NOT NULL OR cofrinho_id IS NOT NULL
                            OR recurring_bill_id IS NOT NULL), false) AS mixed,
           count(*) FILTER (WHERE date <= ${through}::date)
             > count(DISTINCT date_trunc('month', date::timestamp)) FILTER (WHERE date <= ${through}::date)
             AS shared_month
    FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId}`);
  return expectRow(rows);
};

/**
 * D44: deletes the series' members after `through`; the rest become `billId`'s payments, out of any series, each
 * keeping its date, amount, note and category.
 */
export const linkSeries = async (
  db: Executor,
  userId: string,
  seriesId: string,
  billId: string,
  through: string,
): Promise<void> => {
  await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId} AND date > ${through}::date`,
  );
  await db.execute(sql`
    UPDATE transactions
    SET recurring_bill_id = ${billId}, series_id = NULL, series_every = NULL, series_open = false,
        series_offset = 0, updated_at = now()
    WHERE user_id = ${userId} AND series_id = ${seriesId}`);
};

/**
 * D55: the user's bill `billIds[i]` paid on `dates[i]` with the month's own amount (D56), else its amount, and its
 * category; a month already paid, another user's bill or a category no longer `bill` writes nothing.
 */
export const insertAutoPayments = async (
  db: Executor,
  userId: string,
  billIds: string[],
  dates: string[],
): Promise<number> => {
  const { rowCount } = await db.execute(sql`
    INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id)
    SELECT b.user_id, d.date, COALESCE(m.amount, b.amount), 'bill', b.category_id, b.id
    FROM UNNEST(${sql.param(billIds)}::uuid[], ${sql.param(dates)}::date[]) AS d(bill_id, date)
    JOIN recurring_bills b ON b.user_id = ${userId} AND b.id = d.bill_id
    JOIN categories c ON c.user_id = b.user_id AND c.id = b.category_id AND c.kind = 'bill'
    LEFT JOIN bill_months m ON m.user_id = b.user_id AND m.bill_id = b.id
         AND m.month = date_trunc('month', d.date)::date
    WHERE NOT COALESCE(m.skipped, false)
    ON CONFLICT DO NOTHING`);
  return rowCount ?? 0;
};

/** Deletes the bill's payment dated `from` to `to`; false when there is none. */
export const deletePayment = async (
  db: Executor,
  userId: string,
  billId: string,
  from: string,
  to: string,
): Promise<boolean> => {
  const { rowCount } = await db.execute(sql`
    DELETE FROM transactions
    WHERE user_id = ${userId} AND recurring_bill_id = ${billId} AND date BETWEEN ${from} AND ${to}`);
  return rowCount === 1;
};

/**
 * Copies of `entry` on each of `dates`, in `seriesId`, with `amounts[i]` on `dates[i]`; they take the series'
 * `series_open` and `series_offset` from a member already written.
 */
export const insertCopies = async (
  db: Executor,
  userId: string,
  entry: CreateTransaction,
  seriesId: string,
  every: RepeatEvery,
  dates: string[],
  amounts: string[],
): Promise<void> => {
  await db.execute(sql`
    INSERT INTO transactions
        (user_id, date, amount, kind, category_id, note, series_id, card_id, series_every, series_open, series_offset)
    SELECT ${userId}::uuid, c.d, c.a, ${entry.kind}::text, ${entry.category_id}::uuid, ${entry.note ?? null}::text,
           ${seriesId}::uuid, ${entry.card_id ?? null}::uuid, ${every}::text, s.series_open, s.series_offset
    FROM UNNEST(${sql.param(dates)}::date[], ${sql.param(amounts)}::numeric[]) AS c(d, a)
    CROSS JOIN (SELECT series_open, series_offset FROM transactions
                WHERE user_id = ${userId} AND series_id = ${seriesId} LIMIT 1) s`);
};

/** False when the entry is gone or already in a series. */
export const setSeries = async (
  db: Executor,
  userId: string,
  id: string,
  seriesId: string,
  every: RepeatEvery,
  open: boolean,
): Promise<boolean> => {
  const rows = await db
    .update(transactions)
    .set({ seriesId, seriesEvery: every, seriesOpen: open, updatedAt: sql`now()` })
    .where(and(eq(transactions.userId, userId), eq(transactions.id, id), isNull(transactions.seriesId)))
    .returning({ id: transactions.id });
  return rows.length === 1;
};

/** D36: opens or closes every member of the series. */
export const setOpen = async (db: Executor, userId: string, seriesId: string, open: boolean): Promise<void> => {
  await db
    .update(transactions)
    .set({ seriesOpen: open, updatedAt: sql`now()` })
    .where(
      and(eq(transactions.userId, userId), eq(transactions.seriesId, seriesId), ne(transactions.seriesOpen, open)),
    );
};

/** D36: deletes the series' members after entry `id` dated `date`, in series order. */
export const deleteAfter = async (
  db: Executor,
  userId: string,
  seriesId: string,
  date: string,
  id: string,
): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions
    WHERE user_id = ${userId} AND series_id = ${seriesId} AND (date, id) > (${date}::date, ${id}::uuid)`);
};

/**
 * R6: the series' members dated after `from` take `entry`'s kind, category and note, its card with `card` (each keeps
 * its own otherwise), and `amount` when given; without it each keeps its own (parcelas differ by the remainder).
 */
export const updateFollowing = async (
  db: Executor,
  userId: string,
  seriesId: string,
  from: string,
  entry: CreateTransaction,
  amount: string | null,
  card: boolean,
): Promise<void> => {
  await db.execute(sql`
    UPDATE transactions
    SET amount = COALESCE(${amount}::numeric, amount), kind = ${entry.kind}, category_id = ${entry.category_id},
        note = ${entry.note ?? null}, card_id = CASE WHEN ${card} THEN ${entry.card_id ?? null}::uuid ELSE card_id END,
        updated_at = now()
    WHERE user_id = ${userId} AND series_id = ${seriesId} AND date > ${from}::date`);
};

/** Deletes the series' members dated `from` on. */
export const deleteFollowing = async (db: Executor, userId: string, seriesId: string, from: string): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId} AND date >= ${from}::date`);
};

/**
 * D36: the last member of each of the user's open series whose next member falls by `until`, a month's last day: one
 * step after the last member lands in the next member's month. A series whose card is archived stops growing (D28).
 */
export const openSeriesBehind = async (db: Executor, userId: string, until: string): Promise<string[]> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT id FROM (
      SELECT DISTINCT ON (series_id) id, date, series_every, card_id FROM transactions
      WHERE user_id = ${userId} AND series_open ORDER BY series_id, date DESC, id DESC) last
    WHERE last.date + CASE last.series_every WHEN 'week' THEN interval '7 days'
                                             WHEN 'year' THEN interval '1 year'
                                             ELSE interval '1 month' END <= ${until}::date
      AND NOT EXISTS (SELECT 1 FROM recurring_bills card
                      WHERE card.user_id = ${userId} AND card.id = last.card_id AND card.archived_at IS NOT NULL)`);
  return rows.map((row) => row.id);
};

/** M3 (D32): the dates of the series' last four members, last first. */
export const seriesEnd = async (db: Executor, userId: string, seriesId: string): Promise<string[]> => {
  const { rows } = await db.execute<{ date: string }>(sql`
    SELECT date::text AS date FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId}
    ORDER BY date DESC, id DESC LIMIT 4`);
  return rows.map((row) => row.date);
};

export type Member = { id: string; date: string; card_id: string | null };

/** M1, D30b: the series' members dated `from` on, by `(date, id)`, with their card. */
export const membersFrom = async (db: Executor, userId: string, seriesId: string, from: string): Promise<Member[]> => {
  const { rows } = await db.execute<Member>(sql`
    SELECT id, date::text AS date, card_id FROM transactions
    WHERE user_id = ${userId} AND series_id = ${seriesId} AND date >= ${from}::date
    ORDER BY date, id`);
  return rows;
};

/** M1, M6: `dates[i]` onto entry `ids[i]`; nothing else changes. */
export const setDates = async (db: Executor, userId: string, ids: string[], dates: string[]): Promise<void> => {
  await db.execute(sql`
    UPDATE transactions t SET date = m.date, updated_at = now()
    FROM UNNEST(${sql.param(ids)}::uuid[], ${sql.param(dates)}::date[]) AS m(id, date)
    WHERE t.user_id = ${userId} AND t.id = m.id`);
};

/** L3: deletes the series' members positioned after `keep` by `(date, id)`, `series_offset` counted. */
export const deleteBeyond = async (db: Executor, userId: string, seriesId: string, keep: number): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions WHERE user_id = ${userId} AND id IN (
      SELECT id FROM (
        SELECT id, series_offset + row_number() OVER (ORDER BY date, id) AS position
        FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId}) m
      WHERE m.position > ${keep})`);
};
