import { sql } from "drizzle-orm";

import { paidMonth } from "../../shared/db/cards.ts";
import type { Executor } from "../../shared/db/client.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { byName, byText } from "../../shared/text/text.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import type { Bill, CreateBill, SetBillMonth } from "./schemas.ts";

const billColumns = sql`id, category_id, name, amount::text AS amount, due_day,
  (last_month IS NULL OR installments IS NOT NULL) AS active, closing_day,
  credit_limit::text AS credit_limit, network, last_month::text AS last_month, installments, variable`;

const findWhere = async (db: Executor, condition: ReturnType<typeof sql>): Promise<Bill | undefined> => {
  const { rows } = await db.execute<Bill>(sql`SELECT ${billColumns} FROM recurring_bills WHERE ${condition}`);
  return rows[0];
};

export const listBills = async (
  db: Executor,
  userId: string,
  includeInactive: boolean,
  thisMonth: string,
): Promise<Bill[]> => {
  const { rows } = await db.execute<Bill>(sql`
    SELECT ${billColumns} FROM recurring_bills
    WHERE user_id = ${userId} AND archived_at IS NULL
      AND (${includeInactive} OR last_month IS NULL OR last_month >= ${thisMonth}::date)
    ORDER BY due_day, lower(name), id`);
  return rows.sort(
    (left, right) => left.due_day - right.due_day || byName(left.name, right.name) || byText(left.id, right.id),
  );
};

export const findBill = (db: Executor, userId: string, id: string): Promise<Bill | undefined> =>
  findWhere(db, sql`user_id = ${userId} AND id = ${id} AND archived_at IS NULL`);

export const countBills = async (db: Executor, userId: string): Promise<number> => {
  const { rows } = await db.execute<{ held: number }>(
    sql`SELECT count(*)::int AS held FROM recurring_bills WHERE user_id = ${userId}`,
  );
  return expectRow(rows).held;
};

/** D28: also an archived card whose faturas still owe. */
export const findPayable = (db: Executor, userId: string, id: string): Promise<Bill | undefined> =>
  findWhere(db, sql`user_id = ${userId} AND id = ${id} AND (archived_at IS NULL OR closing_day IS NOT NULL)`);

export const insertBill = async (
  db: Executor,
  userId: string,
  bill: CreateBill & { amount: string | null; category_id: string },
): Promise<Bill> => {
  const today = todaySaoPaulo();
  const { rows } = await db.execute<Bill>(sql`
    INSERT INTO recurring_bills
      (user_id, name, amount, due_day, category_id, closing_day, credit_limit, network, installments, last_month, variable,
       active_since, auto_paid_through)
    VALUES (${userId}, ${bill.name}, ${bill.amount}::numeric, ${bill.due_day}, ${bill.category_id}::uuid,
            ${bill.closing_day ?? null}::smallint, ${bill.credit_limit ?? null}::numeric, ${bill.network ?? null},
            ${bill.installments ?? null}::smallint, ${bill.last_month ?? null}::date, ${bill.variable === true}, ${today}::date, ${today}::date - 1)
    RETURNING ${billColumns}`);
  return expectRow(rows);
};

/** D13: `restart` moves `active_since` to the São Paulo today; D55: auto-pay starts again from today. */
export const updateBill = async (
  db: Executor,
  userId: string,
  id: string,
  bill: CreateBill & { amount: string | null; category_id: string; closing_day: number | null },
  lastMonth: string | null,
  restart: boolean,
): Promise<Bill | undefined> => {
  const today = todaySaoPaulo();
  const { rows } = await db.execute<Bill>(sql`
    UPDATE recurring_bills
    SET name = ${bill.name}, amount = ${bill.amount}::numeric, due_day = ${bill.due_day},
        category_id = ${bill.category_id}::uuid, closing_day = ${bill.closing_day}::smallint,
        credit_limit = ${bill.credit_limit ?? null}::numeric, network = ${bill.network ?? null},
        last_month = ${lastMonth}::date, installments = ${bill.installments ?? null}::smallint, variable = ${bill.variable === true},
        active_since = CASE WHEN ${restart} THEN ${today}::date ELSE active_since END,
        auto_paid_through = CASE WHEN ${restart} THEN LEAST(auto_paid_through, ${today}::date - 1)
          ELSE auto_paid_through END,
        updated_at = now()
    WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL
    RETURNING ${billColumns}`);
  return rows[0];
};

export const lastPaid = async (db: Executor, userId: string, billId: string): Promise<string | null> => {
  const { rows } = await db.execute<{ paid: string | null }>(sql`
    SELECT max(${paidMonth})::text AS paid FROM transactions WHERE user_id = ${userId} AND recurring_bill_id = ${billId}`);
  return expectRow(rows).paid;
};

export const archiveBill = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rowCount } = await db.execute(sql`
    UPDATE recurring_bills SET archived_at = now(), updated_at = now()
    WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL`);
  return rowCount === 1;
};

/** The open series with a purchase on the card, in the order their locks are taken. */
export const openCardSeries = async (db: Executor, userId: string, cardId: string): Promise<string[]> => {
  const { rows } = await db.execute<{ series_id: string }>(sql`
    SELECT DISTINCT series_id FROM transactions
    WHERE user_id = ${userId} AND card_id = ${cardId} AND series_open ORDER BY series_id`);
  return rows.map((row) => row.series_id);
};

/** SOL-305: a series that later moved to another card stays open there. */
export const endCardSeries = async (db: Executor, userId: string, cardId: string, today: string): Promise<void> => {
  const { rows } = await db.execute<{ series_id: string }>(sql`
    SELECT last.series_id FROM (
      SELECT DISTINCT ON (series_id) series_id, card_id FROM transactions
      WHERE user_id = ${userId} AND series_open ORDER BY series_id, date DESC, id DESC) last
    WHERE last.card_id = ${cardId}`);
  await db.execute(sql`
    DELETE FROM transactions
    WHERE user_id = ${userId} AND card_id = ${cardId} AND series_open AND date > ${today}::date`);
  await db.execute(sql`
    UPDATE transactions SET series_open = false, series_grown_through = NULL, updated_at = now()
    WHERE user_id = ${userId} AND series_id = ANY(${sql.param(rows.map((row) => row.series_id))}::uuid[])`);
};

export const billCategoryIds = async (db: Executor, userId: string, ids: string[]): Promise<string[]> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    SELECT id FROM categories
    WHERE user_id = ${userId} AND id = ANY(${sql.param(ids)}::uuid[]) AND kind = 'bill' AND archived_at IS NULL`);
  return rows.map((row) => row.id);
};

const exists = async (db: Executor, query: ReturnType<typeof sql>): Promise<boolean> => {
  const { rows } = await db.execute<{ found: boolean }>(sql`SELECT EXISTS (${query}) AS found`);
  return expectRow(rows).found;
};

export const isBillCategory = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM categories WHERE user_id = ${userId} AND id = ${id} AND kind = 'bill'`);

export const isSavingsCategory = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(
    db,
    sql`SELECT 1 FROM categories c
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      WHERE c.user_id = ${userId} AND c.id = ${id} AND (c.is_savings OR COALESCE(p.is_savings, false))`,
  );

export const insertAll = async (
  db: Executor,
  userId: string,
  bills: (CreateBill & { amount: string | null })[],
): Promise<void> => {
  const categoryIds = bills.map((bill) => {
    if (bill.category_id == null) throw new Error("a conta fixa always has a category");
    return bill.category_id;
  });
  const today = todaySaoPaulo();
  await db.execute(sql`
    INSERT INTO recurring_bills
      (user_id, name, amount, due_day, category_id, closing_day, variable, active_since, auto_paid_through)
    SELECT ${userId}::uuid, *, ${today}::date, ${today}::date - 1
    FROM UNNEST(${sql.param(bills.map((bill) => bill.name))}::text[],
                ${sql.param(bills.map((bill) => bill.amount))}::numeric[],
                ${sql.param(bills.map((bill) => bill.due_day))}::smallint[],
                ${sql.param(categoryIds)}::uuid[],
                ${sql.param(bills.map((bill) => bill.closing_day ?? null))}::smallint[],
                ${sql.param(bills.map((bill) => bill.variable === true))}::boolean[])`);
};

/** D56 */
export const monthAmount = async (
  db: Executor,
  userId: string,
  billId: string,
  month: string,
): Promise<string | null> => {
  const { rows } = await db.execute<{ amount: string | null }>(sql`
    SELECT amount::text AS amount FROM bill_months
    WHERE user_id = ${userId} AND bill_id = ${billId} AND month = ${month}::date`);
  return rows[0]?.amount ?? null;
};

/** D56 */
export const setMonth = async (
  db: Executor,
  userId: string,
  billId: string,
  month: string,
  input: SetBillMonth,
): Promise<void> => {
  await db.execute(sql`
    INSERT INTO bill_months (user_id, bill_id, month, amount, skipped)
    VALUES (${userId}, ${billId}, ${month}::date, ${input.amount ?? null}::numeric, ${input.skipped})
    ON CONFLICT (user_id, bill_id, month)
    DO UPDATE SET amount = EXCLUDED.amount, skipped = EXCLUDED.skipped, updated_at = now()`);
};

/** D56 */
export const deleteMonth = async (db: Executor, userId: string, billId: string, month: string): Promise<void> => {
  await db.execute(
    sql`DELETE FROM bill_months WHERE user_id = ${userId} AND bill_id = ${billId} AND month = ${month}::date`,
  );
};

/** SOL-294: the month is owed again; its own amount stays. */
export const clearSkip = async (db: Executor, userId: string, billId: string, month: string): Promise<void> => {
  await db.execute(sql`
    DELETE FROM bill_months
    WHERE user_id = ${userId} AND bill_id = ${billId} AND month = ${month}::date AND amount IS NULL`);
  await db.execute(sql`
    UPDATE bill_months SET skipped = false, updated_at = now()
    WHERE user_id = ${userId} AND bill_id = ${billId} AND month = ${month}::date AND skipped`);
};

/** SOL-295 R9: the month due on `due` settles on the next request. */
export const rewind = async (db: Executor, userId: string, id: string, due: string): Promise<void> => {
  await db.execute(sql`
    UPDATE recurring_bills SET auto_paid_through = LEAST(auto_paid_through, ${due}::date - 1)
    WHERE user_id = ${userId} AND id = ${id}`);
};

/** D55 */
export const anyBehind = (db: Executor, userId: string, today: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM recurring_bills WHERE user_id = ${userId} AND auto_paid_through < ${today}::date`);

/** D55 */
export const behind = async (db: Executor, userId: string, today: string): Promise<[string, string][]> => {
  const { rows } = await db.execute<{ id: string; through: string }>(sql`
    SELECT id, auto_paid_through::text AS through FROM recurring_bills
    WHERE user_id = ${userId} AND auto_paid_through < ${today}::date ORDER BY id`);
  return rows.map((row) => [row.id, row.through]);
};

/** D55: only bills whose watermark did not move since `read`; one created or resumed meanwhile pays on the next request. */
export const paidThrough = async (
  db: Executor,
  userId: string,
  read: [string, string][],
  today: string,
): Promise<void> => {
  await db.execute(sql`
    UPDATE recurring_bills b SET auto_paid_through = ${today}::date
    FROM UNNEST(${sql.param(read.map(([id]) => id))}::uuid[], ${sql.param(read.map(([, old]) => old))}::date[])
      AS r(id, old)
    WHERE b.user_id = ${userId} AND b.id = r.id AND b.auto_paid_through = r.old`);
};
