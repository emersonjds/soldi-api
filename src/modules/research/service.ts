import { sql } from "drizzle-orm";

import { monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Executor } from "../../shared/db/client.ts";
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
    WITH participants AS (
      SELECT s.user_id, s.opening_date FROM settings s
      WHERE s.currency = 'BRL' AND (
        SELECT e.granted FROM consent_events e WHERE e.user_id = s.user_id AND e.purpose = 'research'
        ORDER BY e.created_at DESC LIMIT 1)
    ), spent AS (
      SELECT c.name AS category, width_bucket(SUM(t.amount), ${sql.param(BAND_LIMITS)}::numeric[]) AS band
      FROM participants person
      JOIN transactions t ON t.user_id = person.user_id AND t.date >= person.opening_date
      JOIN categories c ON c.user_id = t.user_id AND c.id = t.category_id
      JOIN UNNEST(${sql.param(PUBLISHABLE.map((seed) => seed.name))}::text[],
                  ${sql.param(PUBLISHABLE.map((seed) => seed.kind))}::text[]) AS seed(name, kind)
        ON seed.name = c.name AND seed.kind = c.kind
      LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
      LEFT JOIN recurring_bills b ON b.user_id = t.user_id AND b.id = t.recurring_bill_id
      WHERE t.date BETWEEN ${from}::date AND ${to}::date
        AND t.kind <> 'income' AND t.cofrinho_id IS NULL AND b.closing_day IS NULL
        AND NOT (c.is_savings OR COALESCE(p.is_savings, false))
      GROUP BY t.user_id, c.name
    )
    SELECT category, band, count(*)::int AS people FROM spent GROUP BY category, band`);
  return rows;
};

/** D65: the only reader of research data; a finished `YYYY-MM` of people whose latest decision is a grant. */
export const categorySpending = async (
  db: Executor,
  { month, audience }: { month: string; audience: Audience },
): Promise<SpendingStatistics> => {
  const from = parseMonth(month);
  const to = monthEnd(from);
  if (to >= todaySaoPaulo()) throw AppError.invalid("month", "must be a finished month");
  const counts = await countSpenders(db, from, to);
  return { month, audience, currency: "BRL", categories: publishSpending(counts, audience) };
};
