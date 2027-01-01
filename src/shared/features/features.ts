import { and, eq, isNotNull, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";

import { describeCause } from "../cause/cause.ts";
import type { Database } from "../db/client.ts";
import { ownerAccount, users } from "../db/schema.ts";

/** The owner's account id: bound once to the verified account with the address, and never moved. */
export const bindOwner = async (db: Database, email: string | undefined): Promise<string | undefined> => {
  if (!email) return undefined;
  try {
    await db
      .insert(ownerAccount)
      .select(
        db
          .select({ singleton: sql<boolean>`true`.as("singleton"), accountId: users.id })
          .from(users)
          .where(and(eq(users.email, email), isNotNull(users.emailVerifiedAt))),
      )
      .onConflictDoNothing();
    const [owner] = await db.select({ accountId: ownerAccount.accountId }).from(ownerAccount);
    if (owner === undefined) {
      console.error(JSON.stringify({ level: "warn", msg: "owner not bound: no verified account has the address" }));
    }
    return owner?.accountId;
  } catch (error) {
    const cause = describeCause(error instanceof DrizzleQueryError ? error.cause : error);
    console.error(JSON.stringify({ level: "error", msg: "owner lookup failed", cause }));
    return undefined;
  }
};
