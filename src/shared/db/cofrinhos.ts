import { Decimal } from "decimal.js";
import { sql } from "drizzle-orm";

import { AppError, expectRow } from "../http/problem.ts";
import { Money } from "../money/money.ts";
import type { Executor } from "./client.ts";
import { lockEntries } from "./locks.ts";

/**
 * D57, D58 (`cofrinhos::{domain, repo, service}`): the guard every entry write runs and the erase of a deleted
 * cofrinho. Shared because transactions, settings, categories and bills run it, and cofrinhos imports them.
 */

/** D58: each cofrinho's lowest running balance, by cofrinho id. */
export type LowestDays = Map<string, Decimal>;

/**
 * D58 (B3): the lowest running balance over the days from `opening` to `today`, zero before any movement; `days` are
 * `[date, signed amount]` rows in any order.
 */
export const lowest = (days: [string, string][], opening: string, today: string): Decimal => {
  const byDay = new Map<string, Decimal>();
  for (const [date, amount] of days) {
    if (date >= opening && date <= today) byDay.set(date, (byDay.get(date) ?? new Money(0)).plus(amount));
  }
  let running: Decimal = new Money(0);
  let low: Decimal = new Money(0);
  for (const [, amount] of [...byDay].sort(([earlier], [later]) => earlier.localeCompare(later))) {
    running = running.plus(amount);
    low = Decimal.min(low, running);
  }
  return low;
};

/** D58 (B5): refuses when a cofrinho's lowest day falls below zero and below its lowest before. */
export const checkLowest = (before: LowestDays, after: LowestDays): void => {
  const worse = [...after].some(([id, low]) => low.lt(0) && low.lt(before.get(id) ?? 0));
  if (worse) throw AppError.rule("insufficient-cofrinho", "The cofrinho would hold less than nothing on some day.");
};

/** D58: a resgate is dated today or earlier. */
export const checkResgateDate = (date: string, today: string): void => {
  if (date > today) throw AppError.rule("future-resgate", "A resgate is dated today or earlier.");
};

export const checkEmpty = (balance: string): void => {
  if (new Money(balance).gt(0)) {
    throw AppError.rule("cofrinho-not-empty", "Withdraw everything before archiving the cofrinho.");
  }
};

const checkNoBill = (hasBill: boolean): void => {
  if (hasBill) throw AppError.rule("cofrinho-has-bill", "Delete the conta fixa that saves into this cofrinho first.");
};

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
const balance = async (db: Executor, userId: string, id: string, opening: string, today: string): Promise<string> => {
  const { rows } = await db.execute<{ balance: string }>(sql`
    SELECT COALESCE(SUM(CASE WHEN category_id = ${id} THEN amount ELSE -amount END), 0)::text AS balance
    FROM transactions
    WHERE user_id = ${userId} AND (category_id = ${id} OR cofrinho_id = ${id})
      AND date BETWEEN ${opening} AND ${today}`);
  return expectRow(rows).balance;
};

/** An unarchived conta fixa that saves into the cofrinho now, or did once through one of its payments. */
const hasBill = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ exists: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM recurring_bills b
      WHERE b.user_id = ${userId} AND b.archived_at IS NULL
        AND (b.category_id = ${id}
             OR EXISTS (SELECT 1 FROM transactions t
                        WHERE t.user_id = ${userId} AND t.recurring_bill_id = b.id
                          AND t.category_id = ${id}))) AS exists`);
  return expectRow(rows).exists;
};

const deleteMovements = async (db: Executor, userId: string, id: string): Promise<void> => {
  await db.execute(
    sql`DELETE FROM transactions WHERE user_id = ${userId} AND (category_id = ${id} OR cofrinho_id = ${id})`,
  );
};

/**
 * D58: each cofrinho's lowest day from `opening`, read under the caller's settings lock (B6), so a write checked
 * against it runs alone. The Rust server reads `opening` itself; the caller passes it here, holding the same lock.
 * ponytail: reads every cofrinho of the user; per-id filter if one user's cofrinho days outgrow a query.
 */
export const lowestDays = async (db: Executor, userId: string, opening: string, today: string): Promise<LowestDays> => {
  const days = new Map<string, [string, string][]>();
  for (const { cofrinho, date, amount } of await cofrinhoDays(db, userId, opening, today)) {
    const rows = days.get(cofrinho) ?? [];
    rows.push([date, amount]);
    days.set(cofrinho, rows);
  }
  return new Map([...days].map(([id, rows]) => [id, lowest(rows, opening, today)]));
};

/** D58 (B3, B5): after a write, against `lowestDays` taken before it in the same transaction. */
export const checkNeverNegative = async (
  db: Executor,
  userId: string,
  opening: string,
  today: string,
  before: LowestDays,
): Promise<void> => checkLowest(before, await lowestDays(db, userId, opening, today));

/** D57: an empty cofrinho no conta fixa saves into loses its deposits and resgates, under the entry lock. */
export const eraseMovements = async (
  db: Executor,
  userId: string,
  id: string,
  opening: string,
  today: string,
): Promise<void> => {
  await lockEntries(db, userId);
  checkEmpty(await balance(db, userId, id, opening, today));
  checkNoBill(await hasBill(db, userId, id));
  await deleteMovements(db, userId, id);
};
