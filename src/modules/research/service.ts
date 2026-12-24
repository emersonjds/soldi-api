import { sql } from "drizzle-orm";

import { monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { AppError } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import {
  type Audience,
  BAND_LIMITS,
  type BandCount,
  PUBLISHABLE,
  publishSpending,
  type SpendingGroup,
} from "./domain.ts";

export type { Audience } from "./domain.ts";

export type SpendingStatistics = {
  month: string;
  audience: Audience;
  currency: "BRL";
  categories: SpendingGroup[];
};

/** Exact and unsuppressed, so never exported. An entry counts in its own category, never in the parent too. */
const countSpenders = async (db: Executor, from: string, to: string): Promise<BandCount[]> => {
  const { rows } = await db.execute<BandCount>(sql`
    WITH participants AS MATERIALIZED (
      SELECT s.user_id, s.opening_date FROM settings s
      WHERE s.currency = 'BRL' AND (
        SELECT e.granted FROM consent_events e WHERE e.user_id = s.user_id AND e.purpose = 'research'
        ORDER BY e.created_at DESC, e.granted LIMIT 1)
    ), sums AS MATERIALIZED (
      SELECT t.user_id, t.category_id, SUM(t.amount) AS amount
      FROM participants person
      JOIN transactions t ON t.user_id = person.user_id AND t.date >= person.opening_date
      WHERE t.date BETWEEN ${from}::date AND ${to}::date AND t.kind <> 'income' AND t.cofrinho_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM recurring_bills b WHERE b.id = t.recurring_bill_id AND b.closing_day IS NOT NULL)
      GROUP BY t.user_id, t.category_id
    ), seeded AS MATERIALIZED (
      SELECT c.id, c.name FROM categories c
      JOIN UNNEST(${sql.param(PUBLISHABLE.map((seed) => seed.name))}::text[],
                  ${sql.param(PUBLISHABLE.map((seed) => seed.kind))}::text[]) AS seed(name, kind)
        ON seed.name = c.name AND seed.kind = c.kind
      LEFT JOIN categories p ON p.id = c.parent_id
      WHERE NOT (c.is_savings OR COALESCE(p.is_savings, false))
    ), spent AS (
      SELECT seeded.name AS category, width_bucket(SUM(sums.amount), ${sql.param(BAND_LIMITS)}::numeric[]) AS band
      FROM sums JOIN seeded ON seeded.id = sums.category_id
      GROUP BY sums.user_id, seeded.name
    )
    SELECT category, band, count(*)::int AS people FROM spent GROUP BY category, band`);
  return rows;
};

const storedResult = async (db: Executor, from: string) => {
  const { rows } = await db.execute<{ audience: Audience; categories: SpendingGroup[] }>(
    sql`SELECT audience, categories FROM research_results WHERE month = ${from}::date`,
  );
  return rows[0];
};

/** The first run of a month wins; a simultaneous one waits for its insert and reads its result. */
const storeResult = async (db: Executor, from: string, audience: Audience, categories: SpendingGroup[]) => {
  await db.execute(sql`
    INSERT INTO research_results (month, audience, categories)
    VALUES (${from}::date, ${audience}, ${JSON.stringify(categories)}::jsonb)
    ON CONFLICT (month) DO NOTHING`);
  return storedResult(db, from);
};

/**
 * D65: the only reader of research data; a finished `YYYY-MM` of people whose latest decision is a grant.
 * The first run is stored and answered from then on, to its audience only. Takes no open transaction: a rollback
 * would forget a result the caller already holds.
 */
export const categorySpending = async (
  db: Database,
  { month, audience }: { month: string; audience: Audience },
): Promise<SpendingStatistics> => {
  const from = parseMonth(month);
  const to = monthEnd(from);
  if (to >= todaySaoPaulo()) throw AppError.invalid("month", "must be a finished month");
  const result =
    (await storedResult(db, from)) ??
    (await storeResult(db, from, audience, publishSpending(await countSpenders(db, from, to), audience)));
  if (result?.audience !== audience) {
    throw AppError.conflict("research-month-released", "This month was already released to another audience.");
  }
  return { month, audience, currency: "BRL", categories: result.categories };
};
