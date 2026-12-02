import { and, eq, isNull, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { users } from "../../shared/db/schema.ts";
import type { User } from "./schemas.ts";

/** `undefined` when the user was onboarded before. The row stays locked until the transaction ends, so a concurrent second call waits and then gets `undefined`. */
export const markOnboarded = async (db: Executor, userId: string): Promise<User | undefined> => {
  const [user] = await db
    .update(users)
    .set({ onboardedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(users.id, userId), isNull(users.onboardedAt)))
    .returning({
      id: users.id,
      email: users.email,
      name: users.name,
      onboarded: sql<boolean>`true`,
      tour_seen: sql<boolean>`${users.tourSeenAt} IS NOT NULL`,
      email_verified: sql<boolean>`${users.emailVerifiedAt} IS NOT NULL`,
    });
  return user;
};
