import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import type { FastifyRequest } from "fastify";

import { userOf } from "../auth/auth.ts";
import { describeCause } from "../cause/cause.ts";
import type { Database, Executor } from "../db/client.ts";
import { featureChanges, ownerAccount, users } from "../db/schema.ts";
import { AppError } from "../http/problem.ts";

export const FEATURES = ["cards"] as const;

export type Feature = (typeof FEATURES)[number];
export type FeatureChange = typeof featureChanges.$inferSelect;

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

/** The change in force per feature. */
export const latestChanges = async (db: Executor): Promise<Map<string, FeatureChange>> => {
  const changes = await db
    .selectDistinctOn([featureChanges.feature])
    .from(featureChanges)
    .orderBy(featureChanges.feature, desc(featureChanges.id));
  return new Map(changes.map((change) => [change.feature, change]));
};

export const accessOf = async (
  db: Executor,
  ownerId: string | undefined,
  userId: string,
): Promise<{ admin: boolean; features: Feature[] }> => {
  const admin = userId === ownerId;
  const changes = await latestChanges(db);
  const features = FEATURES.filter((feature) => {
    const state = changes.get(feature)?.state;
    return state === "everyone" || (state === "only-me" && admin);
  });
  return { admin, features };
};

/** Route `onRequest` hook, after `signedIn`: anyone but the owner gets the 404 of an unknown path. */
export const ownerOnly =
  (ownerId: string | undefined) =>
  async (request: FastifyRequest): Promise<void> => {
    if (userOf(request).id !== ownerId) throw AppError.notFound();
  };

/** Route `onRequest` hook, after `signedIn`: an account that does not see the feature gets that same 404. */
export const requiresFeature =
  (db: Executor, ownerId: string | undefined, feature: Feature) =>
  async (request: FastifyRequest): Promise<void> => {
    const { features } = await accessOf(db, ownerId, userOf(request).id);
    if (!features.includes(feature)) throw AppError.notFound();
  };
