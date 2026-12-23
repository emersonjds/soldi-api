import { and, desc, eq, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { consentEvents } from "../../shared/db/schema.ts";
import type { UpdateConsent } from "./schemas.ts";

export type Purpose = typeof consentEvents.$inferSelect.purpose;
export type Decision = Pick<typeof consentEvents.$inferSelect, "granted" | "policyVersion" | "createdAt">;

export const findDecision = async (db: Executor, userId: string, purpose: Purpose): Promise<Decision | undefined> => {
  const [newest] = await db
    .select({
      granted: consentEvents.granted,
      policyVersion: consentEvents.policyVersion,
      createdAt: consentEvents.createdAt,
    })
    .from(consentEvents)
    .where(and(eq(consentEvents.userId, userId), eq(consentEvents.purpose, purpose)))
    .orderBy(desc(consentEvents.createdAt))
    .limit(1);
  return newest;
};

/** One decision of a user at a time, so a repeated one sees the row before it. */
export const lockDecisions = async (db: Executor, userId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('consents:' || ${userId}::text, 0))`);
};

/** Dated after the user's last decision even when the database clock steps back. */
export const insertDecision = async (
  db: Executor,
  userId: string,
  purpose: Purpose,
  { granted, policy_version: policyVersion }: UpdateConsent,
): Promise<void> => {
  await db.insert(consentEvents).values({
    userId,
    purpose,
    granted,
    policyVersion,
    createdAt: sql`greatest(clock_timestamp(), (
      SELECT max(created_at) + interval '1 microsecond' FROM consent_events
      WHERE user_id = ${userId} AND purpose = ${purpose}))`,
  });
};
