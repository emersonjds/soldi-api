import { sql } from "drizzle-orm";

import { faturaDue, firstOf } from "../calendar/calendar.ts";
import { AppError, expectRow } from "../http/problem.ts";
import type { Executor } from "./client.ts";

/**
 * D28, D30b (`bills::repo::{find_card, find_any_card, paid_in}`, `bills::service::check_fatura_open`): cards and their
 * faturas. Shared because transactions checks them and bills, which imports transactions, owns them.
 */

/** One of the user's unarchived cards. */
export const cardIsLive = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ live: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM recurring_bills
      WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL AND closing_day IS NOT NULL) AS live`);
  return expectRow(rows).live;
};

/** The user's card, archived or not. */
const findAnyCard = async (
  db: Executor,
  userId: string,
  id: string,
): Promise<{ closing_day: number; due_day: number } | undefined> => {
  const { rows } = await db.execute<{ closing_day: number; due_day: number }>(sql`
    SELECT closing_day, due_day FROM recurring_bills
    WHERE user_id = ${userId} AND id = ${id} AND closing_day IS NOT NULL`);
  return rows[0];
};

/** Whether the bill has a payment dated in one of `months` (each a month's first day). */
export const paidIn = async (db: Executor, userId: string, id: string, months: string[]): Promise<boolean> => {
  const { rows } = await db.execute<{ paid: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM transactions
      WHERE user_id = ${userId} AND recurring_bill_id = ${id}
        AND date_trunc('month', date)::date = ANY(${sql.param(months)}::date[])) AS paid`);
  return expectRow(rows).paid;
};

/** D30b: a paid fatura is frozen. */
export const faturaPaid = (): AppError => AppError.rule("fatura-paid", "This fatura is already paid.");

/** D30b: whether a spend on the card dated one of `dates` lands in a paid fatura. */
export const faturaIsPaid = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<boolean> => {
  if (cardId == null) return false;
  const card = await findAnyCard(db, userId, cardId);
  if (card === undefined) return false;
  const months = dates.map((date) => firstOf(faturaDue(date, card.closing_day, card.due_day)));
  return paidIn(db, userId, cardId, months);
};

/** D30b: refuses when a spend on the card dated one of `dates` lands in a paid fatura. */
export const checkFaturaOpen = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<void> => {
  if (await faturaIsPaid(db, userId, cardId, dates)) throw faturaPaid();
};
