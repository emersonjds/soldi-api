import { and, eq, isNull, ne, sql } from "drizzle-orm";

import { firstOf } from "../../shared/calendar/calendar.ts";
import { paidMonth } from "../../shared/db/cards.ts";
import type { Executor } from "../../shared/db/client.ts";
import { transactions } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import type { CategoryKind } from "../categories/schemas.ts";
import type { Period } from "./domain.ts";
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
  bill_month: string | null;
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
  bill_month: row.recurring_bill_id === null ? null : (row.bill_month ?? row.date).slice(0, 7),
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
         t.recurring_bill_id, t.cofrinho_id, t.card_id, t.bill_month::text AS bill_month,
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

/** Economia's take in its subcategories'. */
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

/** SOL-290: `month` as its first day, null when `date` already says it. */
const storedMonth = (month: string | null, date: string): string | null => (month === firstOf(date) ? null : month);

export const insertEntry = async (
  db: Executor,
  userId: string,
  input: CreateTransaction,
  seriesId: string | null,
  every: RepeatEvery | null,
  billId: string | null = null,
  cofrinhoId: string | null = null,
  billMonth: string | null = null,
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
      billMonth: storedMonth(billMonth, input.date),
      seriesId,
      seriesEvery: every,
      seriesOffset: (input.first_installment ?? 1) - 1,
      seriesOpen: input.open_ended === true,
    })
    .returning({ id: transactions.id });
  return expectRow(rows).id;
};

export const updateEntry = async (
  db: Executor,
  userId: string,
  id: string,
  input: CreateTransaction,
  billMonth: string | null,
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
      billMonth: storedMonth(billMonth, input.date),
      updatedAt: sql`now()`,
    })
    .where(and(eq(transactions.userId, userId), eq(transactions.id, id)))
    .returning({ id: transactions.id });
  return rows.length === 1;
};

export const deleteEntry = async (db: Executor, userId: string, id: string): Promise<void> => {
  await db.delete(transactions).where(and(eq(transactions.userId, userId), eq(transactions.id, id)));
};

/** SOL-102: with `seriesId`, that series' members dated `from` on. */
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

/** Taken before any row lock. */
export const lockSeries = async (db: Executor, seriesId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${seriesId}::text, 0))`);
};

const inPeriod = (period: Period | null) =>
  period === null ? sql`true` : sql`date BETWEEN ${period.from} AND ${period.to}`;

export const countPeriod = async (db: Executor, userId: string, period: Period | null): Promise<number> => {
  const { rows } = await db.execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM transactions WHERE user_id = ${userId} AND ${inPeriod(period)}`,
  );
  return expectRow(rows).count;
};

/** SOL-67: in lock order. */
export const periodSeries = async (db: Executor, userId: string, period: Period | null): Promise<string[]> => {
  const { rows } = await db.execute<{ series_id: string }>(sql`
    SELECT DISTINCT series_id FROM transactions
    WHERE user_id = ${userId} AND series_id IS NOT NULL AND ${inPeriod(period)} ORDER BY 1`);
  return rows.map((row) => row.series_id);
};

export type Chosen = Period | null | { id: string };

const chosen = (choice: Chosen) => (choice !== null && "id" in choice ? sql`id = ${choice.id}` : inPeriod(choice));

/** SOL-294, SOL-295: a month whose payment goes is not owed again; a fatura, or the one month `choice` names, only once due by `today`. */
export const skipPaidMonths = async (
  db: Executor,
  userId: string,
  choice: Chosen | { billId: string; month: string },
  today: string,
): Promise<void> => {
  const ofMonth = choice !== null && "billId" in choice;
  const picked = ofMonth
    ? sql`recurring_bill_id = ${choice.billId} AND ${paidMonth} = ${choice.month}::date`
    : chosen(choice);
  await db.execute(sql`
    INSERT INTO bill_months (user_id, bill_id, month, skipped)
    SELECT ${userId}::uuid, bill.id, paid.month, true
    FROM (SELECT recurring_bill_id, ${paidMonth} AS month FROM transactions
          WHERE user_id = ${userId} AND recurring_bill_id IS NOT NULL AND ${picked}) paid
    JOIN recurring_bills bill ON bill.user_id = ${userId} AND bill.id = paid.recurring_bill_id
    WHERE (bill.closing_day IS NULL AND NOT ${ofMonth})
       OR LEAST(paid.month + bill.due_day - 1, (paid.month + interval '1 month')::date - 1) <= ${today}::date
    ON CONFLICT (user_id, bill_id, month) DO UPDATE SET skipped = true, updated_at = now()`);
};

const openEnds = (userId: string) => sql`
  SELECT DISTINCT ON (series_id) id, date, series_id, series_every, series_grown_through, card_id FROM transactions
  WHERE user_id = ${userId} AND series_open ORDER BY series_id, date DESC, id DESC`;

/** SOL-294: the last members `choice` takes from open series that keep others; an archived card stopped growing (D28). */
export const openEndsIn = async (db: Executor, userId: string, choice: Chosen): Promise<string[]> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT id FROM (${openEnds(userId)}) last
    WHERE ${chosen(choice)}
      AND EXISTS (SELECT 1 FROM transactions
                  WHERE user_id = ${userId} AND series_id = last.series_id AND NOT (${chosen(choice)}))
      AND NOT EXISTS (SELECT 1 FROM recurring_bills card
                      WHERE card.user_id = ${userId} AND card.id = last.card_id AND card.archived_at IS NOT NULL)
    ORDER BY series_id`);
  return rows.map((row) => row.id);
};

/** SOL-299: growth writes nothing up to the end of the week, month or year of the last member `choice` takes, nor of its period. The caller holds the series locks. */
export const markGrown = async (db: Executor, userId: string, choice: Chosen): Promise<void> => {
  const periodEnd = choice !== null && "to" in choice ? choice.to : null;
  await db.execute(sql`
    UPDATE transactions member
    SET series_grown_through = GREATEST(member.series_grown_through, taken.step_end, ${periodEnd}::date), updated_at = now()
    FROM (SELECT series_id, (date_trunc(series_every, date::timestamp) + ('1 ' || series_every)::interval)::date - 1 AS step_end
          FROM (${openEnds(userId)}) last WHERE ${chosen(choice)}) taken
    WHERE member.user_id = ${userId} AND member.series_id = taken.series_id`);
};

export const grownThrough = async (db: Executor, userId: string, seriesId: string): Promise<string | null> => {
  const { rows } = await db.execute<{ grown: string | null }>(sql`
    SELECT max(series_grown_through)::text AS grown FROM transactions
    WHERE user_id = ${userId} AND series_id = ${seriesId}`);
  return expectRow(rows).grown;
};

export const deletePeriod = async (db: Executor, userId: string, period: Period | null): Promise<number> => {
  const { rowCount } = await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND ${inPeriod(period)}`,
  );
  return rowCount ?? 0;
};

/** R8: false unless it is a standalone `bill` entry. */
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

/** D44: members after `through` go; the rest become `billId`'s payments, out of any series. SOL-299: the months without a member up to its end are skipped, unless a month holds two or lies past the conta's last: that may be the missing payment, moved. */
export const linkSeries = async (
  db: Executor,
  userId: string,
  seriesId: string,
  billId: string,
  through: string,
): Promise<void> => {
  await db.execute(sql`
    WITH member AS (SELECT date_trunc('month', date::timestamp) AS month, series_grown_through AS grown
                    FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId})
    INSERT INTO bill_months (user_id, bill_id, month, skipped)
    SELECT ${userId}::uuid, ${billId}::uuid, span.month::date, true
    FROM (SELECT generate_series(min(month), GREATEST(max(month), max(grown)::timestamp), interval '1 month') AS month
          FROM member) span
    WHERE span.month NOT IN (SELECT month FROM member)
      AND (SELECT count(*) = count(DISTINCT month) FROM member)
      AND NOT EXISTS (SELECT 1 FROM recurring_bills bill JOIN member ON member.month > bill.last_month
                      WHERE bill.user_id = ${userId} AND bill.id = ${billId})`);
  await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId} AND date > ${through}::date`,
  );
  await db.execute(sql`
    UPDATE transactions
    SET recurring_bill_id = ${billId}, series_id = NULL, series_every = NULL, series_open = false,
        series_offset = 0, series_grown_through = NULL, updated_at = now()
    WHERE user_id = ${userId} AND series_id = ${seriesId}`);
};

export const deletePayment = async (db: Executor, userId: string, billId: string, month: string): Promise<boolean> => {
  const { rowCount } = await db.execute(sql`
    DELETE FROM transactions
    WHERE user_id = ${userId} AND recurring_bill_id = ${billId} AND ${paidMonth} = ${month}::date`);
  return rowCount === 1;
};

/** Copies take `series_open` and `series_offset` from a member already written. */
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

/** D36; SOL-299: a series stopped or opened again grows from its last member. */
export const setOpen = async (db: Executor, userId: string, seriesId: string, open: boolean): Promise<void> => {
  await db
    .update(transactions)
    .set({ seriesOpen: open, seriesGrownThrough: null, updatedAt: sql`now()` })
    .where(
      and(eq(transactions.userId, userId), eq(transactions.seriesId, seriesId), ne(transactions.seriesOpen, open)),
    );
};

/** D36: after `(date, id)`, in series order. */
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

/** R6: without `amount` each member keeps its own (parcelas differ by the remainder). */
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

export const deleteFollowing = async (db: Executor, userId: string, seriesId: string, from: string): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId} AND date >= ${from}::date`);
};

/** D36: series whose next member falls by `until`; an archived card stops growth (D28). */
export const openSeriesBehind = async (db: Executor, userId: string, until: string): Promise<string[]> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT id FROM (${openEnds(userId)}) last
    WHERE GREATEST(last.date + CASE last.series_every WHEN 'week' THEN interval '7 days'
                                                      WHEN 'year' THEN interval '1 year'
                                                      ELSE interval '1 month' END,
                   last.series_grown_through + 1) <= ${until}::date
      AND NOT EXISTS (SELECT 1 FROM recurring_bills card
                      WHERE card.user_id = ${userId} AND card.id = last.card_id AND card.archived_at IS NOT NULL)`);
  return rows.map((row) => row.id);
};

/** M3 (D32): last first. */
export const seriesEnd = async (db: Executor, userId: string, seriesId: string): Promise<string[]> => {
  const { rows } = await db.execute<{ date: string }>(sql`
    SELECT date::text AS date FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId}
    ORDER BY date DESC, id DESC LIMIT 4`);
  return rows.map((row) => row.date);
};

export type Member = { id: string; date: string; card_id: string | null };

/** M1, D30b */
export const membersFrom = async (db: Executor, userId: string, seriesId: string, from: string): Promise<Member[]> => {
  const { rows } = await db.execute<Member>(sql`
    SELECT id, date::text AS date, card_id FROM transactions
    WHERE user_id = ${userId} AND series_id = ${seriesId} AND date >= ${from}::date
    ORDER BY date, id`);
  return rows;
};

/** M1, M6 */
export const setDates = async (db: Executor, userId: string, ids: string[], dates: string[]): Promise<void> => {
  await db.execute(sql`
    UPDATE transactions t SET date = m.date, updated_at = now()
    FROM UNNEST(${sql.param(ids)}::uuid[], ${sql.param(dates)}::date[]) AS m(id, date)
    WHERE t.user_id = ${userId} AND t.id = m.id`);
};

/** L3: `series_offset` counted. */
export const deleteBeyond = async (db: Executor, userId: string, seriesId: string, keep: number): Promise<void> => {
  await db.execute(sql`
    DELETE FROM transactions WHERE user_id = ${userId} AND id IN (
      SELECT id FROM (
        SELECT id, series_offset + row_number() OVER (ORDER BY date, id) AS position
        FROM transactions WHERE user_id = ${userId} AND series_id = ${seriesId}) m
      WHERE m.position > ${keep})`);
};
