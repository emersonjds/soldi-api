import { sql } from "drizzle-orm";

import type { Executor } from "./client.ts";

/** SOL-137: taken after any series lock. Shared because transactions and cofrinhos both write entries under it. */
export const lockEntries = async (db: Executor, userId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('entries:' || ${userId}::text, 0))`);
};
