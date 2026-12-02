import { sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import type { BillMonth, MonthBill } from "./domain.ts";
import type { Bill, CreateBill, SetBillMonth } from "./schemas.ts";

const billColumns = sql`id, category_id, name, amount::text AS amount, due_day,
  (last_month IS NULL OR installments IS NOT NULL) AS active, closing_day, last_month::text AS last_month,
  installments, variable`;

const findWhere = async (db: Executor, condition: ReturnType<typeof sql>): Promise<Bill | undefined> => {
  const { rows } = await db.execute<Bill>(sql`SELECT ${billColumns} FROM recurring_bills WHERE ${condition}`);
  return rows[0];
};

/** Unarchived bills by due day, then name; ones that ended before `thisMonth` only with `includeInactive`. */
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
  return rows;
};

/** An unarchived bill of the user. */
export const findBill = (db: Executor, userId: string, id: string): Promise<Bill | undefined> =>
  findWhere(db, sql`user_id = ${userId} AND id = ${id} AND archived_at IS NULL`);

/** A bill the user can pay: unarchived, or an archived card whose faturas still owe (D28). */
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
      (user_id, name, amount, due_day, category_id, closing_day, installments, last_month, variable, active_since,
       auto_paid_through)
    VALUES (${userId}, ${bill.name}, ${bill.amount}::numeric, ${bill.due_day}, ${bill.category_id}::uuid,
            ${bill.closing_day ?? null}::smallint, ${bill.installments ?? null}::smallint,
            ${bill.last_month ?? null}::date, ${bill.variable === true}, ${today}::date, ${today}::date - 1)
    RETURNING ${billColumns}`);
  return expectRow(rows);
};

/**
 * `undefined` when the user has no unarchived bill with this id. D13: `restart` moves `active_since` to the São Paulo
 * today; D55: it and `variable` turning off auto-pay from today.
 */
export const updateBill = async (
  db: Executor,
  userId: string,
  id: string,
  bill: CreateBill & { amount: string | null; category_id: string; closing_day: number | null },
  lastMonth: string | null,
  restart: boolean,
): Promise<Bill | undefined> => {
  const today = todaySaoPaulo();
  const variable = bill.variable === true;
  const { rows } = await db.execute<Bill>(sql`
    UPDATE recurring_bills
    SET name = ${bill.name}, amount = ${bill.amount}::numeric, due_day = ${bill.due_day},
        category_id = ${bill.category_id}::uuid, closing_day = ${bill.closing_day}::smallint,
        last_month = ${lastMonth}::date, installments = ${bill.installments ?? null}::smallint, variable = ${variable},
        active_since = CASE WHEN ${restart} THEN ${today}::date ELSE active_since END,
        auto_paid_through = CASE WHEN ${restart} OR (variable AND NOT ${variable})
          THEN LEAST(auto_paid_through, ${today}::date - 1)
          ELSE auto_paid_through END,
        updated_at = now()
    WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL
    RETURNING ${billColumns}`);
  return rows[0];
};

/** The date of the bill's latest entry. */
export const lastPaid = async (db: Executor, userId: string, billId: string): Promise<string | null> => {
  const { rows } = await db.execute<{ paid: string | null }>(sql`
    SELECT max(date)::text AS paid FROM transactions WHERE user_id = ${userId} AND recurring_bill_id = ${billId}`);
  return expectRow(rows).paid;
};

/** False when the user has no unarchived bill with this id. */
export const archiveBill = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rowCount } = await db.execute(sql`
    UPDATE recurring_bills SET archived_at = now(), updated_at = now()
    WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL`);
  return rowCount === 1;
};

/** Which of `ids` are the user's active `bill` categories. */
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

/** Whether the category is one of the user's `bill` categories, archived included. */
export const isBillCategory = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM categories WHERE user_id = ${userId} AND id = ${id} AND kind = 'bill'`);

/** `Economia` itself or one of its cofrinhos. */
export const isSavingsCategory = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(
    db,
    sql`SELECT 1 FROM categories c
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      WHERE c.user_id = ${userId} AND c.id = ${id} AND (c.is_savings OR COALESCE(p.is_savings, false))`,
  );

/** Whether the bill has an entry dated `from` or later. */
export const paidSince = (db: Executor, userId: string, id: string, from: string): Promise<boolean> =>
  exists(
    db,
    sql`SELECT 1 FROM transactions WHERE user_id = ${userId} AND recurring_bill_id = ${id} AND date >= ${from}::date`,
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

/** D56: `month`'s own amount of the user's bill, when one is set. */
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

/** D56: stores `month`'s own amount or skip of the user's bill. */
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

/** D56: `month` of the user's bill follows the bill again. */
export const deleteMonth = async (db: Executor, userId: string, billId: string, month: string): Promise<void> => {
  await db.execute(
    sql`DELETE FROM bill_months WHERE user_id = ${userId} AND bill_id = ${billId} AND month = ${month}::date`,
  );
};

/** D55: whether a bill of the user was last auto-paid before `today`. */
export const anyBehind = (db: Executor, userId: string, today: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM recurring_bills WHERE user_id = ${userId} AND auto_paid_through < ${today}::date`);

/** D55: each bill of the user last auto-paid before `today`, with that day. */
export const behind = async (db: Executor, userId: string, today: string): Promise<[string, string][]> => {
  const { rows } = await db.execute<{ id: string; through: string }>(sql`
    SELECT id, auto_paid_through::text AS through FROM recurring_bills
    WHERE user_id = ${userId} AND auto_paid_through < ${today}::date ORDER BY id`);
  return rows.map((row) => [row.id, row.through]);
};

/**
 * D55: the bills `read` behind under the lock count as auto-paid through `today`, each only if its watermark did not
 * move since; one created or resumed meanwhile pays on the next request.
 */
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

/**
 * `months::repo::bills`: unarchived bills, stopped ones included (D35), and every card (D28), by due day, then name,
 * with the day each started owing.
 */
export const monthBills = async (db: Executor, userId: string): Promise<MonthBill[]> => {
  const { rows } = await db.execute<MonthBill>(sql`
    SELECT b.id, b.name, c.icon, c.color, b.amount::text AS amount, b.due_day, b.closing_day,
           b.active_since::text AS active_since, b.last_month::text AS last_month, b.installments, b.variable
    FROM recurring_bills b JOIN categories c ON c.user_id = b.user_id AND c.id = b.category_id
    WHERE b.user_id = ${userId} AND (b.archived_at IS NULL OR b.closing_day IS NOT NULL)
    ORDER BY b.due_day, lower(b.name), b.id`);
  return rows;
};

/** `months::repo::bill_months`: the user's month overrides from `from` to `to` (first days). */
export const billMonthRows = async (db: Executor, userId: string, from: string, to: string): Promise<BillMonth[]> => {
  const { rows } = await db.execute<BillMonth>(sql`
    SELECT bill_id, month::text AS month, amount::text AS amount, skipped FROM bill_months
    WHERE user_id = ${userId} AND month BETWEEN ${from}::date AND ${to}::date`);
  return rows;
};
