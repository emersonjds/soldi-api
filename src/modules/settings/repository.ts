import { and, between, eq, isNull, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { recurringBills, settings, transactions } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import type { Settings } from "./schemas.ts";

type Currency = Settings["currency"];

const settingsColumns = {
  opening_balance: settings.openingBalance,
  opening_date: settings.openingDate,
  tier_red: settings.tierRed,
  tier_zero: settings.tierZero,
  tier_yellow: settings.tierYellow,
  tier_green: settings.tierGreen,
  currency: sql<Currency>`${settings.currency}`,
  savings_target_pct: settings.savingsTargetPct,
  daily_estimate: settings.dailyEstimate,
  daily_estimate_on: settings.dailyEstimateOn,
};

export const findSettings = async (db: Executor, userId: string): Promise<Settings> =>
  expectRow(await db.select(settingsColumns).from(settings).where(eq(settings.userId, userId)));

/** Holds the row until the caller's transaction ends. */
export const lockSettings = async (db: Executor, userId: string): Promise<Settings> =>
  expectRow(await db.select(settingsColumns).from(settings).where(eq(settings.userId, userId)).for("update"));

/** R-S2: card spends out exactly like `flowsByDay` (D28). */
export const cashDaily = async (db: Executor, userId: string, from: string, to: string): Promise<string> => {
  const [row] = await db
    .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
    .from(transactions)
    .leftJoin(
      recurringBills,
      and(eq(recurringBills.userId, transactions.userId), eq(recurringBills.id, transactions.cardId)),
    )
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.kind, "daily"),
        between(transactions.date, from, to),
        isNull(recurringBills.closingDay),
      ),
    );
  return row?.total ?? "0";
};

export const updateSettings = async (db: Executor, userId: string, next: Settings): Promise<Settings> =>
  expectRow(
    await db
      .update(settings)
      .set({
        openingBalance: next.opening_balance,
        openingDate: next.opening_date,
        tierRed: next.tier_red,
        tierZero: next.tier_zero,
        tierYellow: next.tier_yellow,
        tierGreen: next.tier_green,
        currency: next.currency,
        savingsTargetPct: next.savings_target_pct,
        dailyEstimate: next.daily_estimate,
        dailyEstimateOn: next.daily_estimate_on,
        updatedAt: sql`now()`,
      })
      .where(eq(settings.userId, userId))
      .returning(settingsColumns),
  );
