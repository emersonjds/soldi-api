import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";

import type { CurrentUser } from "../../shared/auth/auth.ts";
import type { Executor } from "../../shared/db/client.ts";
import { passwordResets, sessions, trustedDevices, users } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { DEVICE_DAYS } from "./domain.ts";

export type User = {
  id: string;
  email: string;
  name: string;
  onboarded: boolean;
  tour_seen: boolean;
  email_verified: boolean;
};

export type UserWithHash = { user: User; passwordHash: string | null };

const userColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  onboarded: sql<boolean>`${users.onboardedAt} IS NOT NULL`,
  tour_seen: sql<boolean>`${users.tourSeenAt} IS NOT NULL`,
  email_verified: sql<boolean>`${users.emailVerifiedAt} IS NOT NULL`,
};

export const insertUser = async (db: Executor, email: string, name: string, passwordHash: string): Promise<User> =>
  expectRow(await db.insert(users).values({ email, name, passwordHash }).returning(userColumns));

export const findUserByEmail = async (db: Executor, email: string): Promise<UserWithHash | undefined> => {
  const [row] = await db
    .select({ ...userColumns, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email));
  if (row === undefined) return undefined;
  const { passwordHash, ...user } = row;
  return { user, passwordHash };
};

export const findUser = async (db: Executor, userId: string): Promise<User> =>
  expectRow(await db.select(userColumns).from(users).where(eq(users.id, userId)));

/** Keeps the first time; a second call changes nothing. */
export const markTourSeen = async (db: Executor, userId: string): Promise<void> => {
  await db
    .update(users)
    .set({ tourSeenAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(users.id, userId), isNull(users.tourSeenAt)));
};

export const updateName = async (db: Executor, userId: string, name: string): Promise<User> =>
  expectRow(
    await db.update(users).set({ name, updatedAt: sql`now()` }).where(eq(users.id, userId)).returning(userColumns),
  );

export const findPasswordHash = async (db: Executor, userId: string): Promise<string | null> =>
  expectRow(await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId))).passwordHash;

/** False when the stored hash is no longer `checked`: another change got there first. */
export const updatePasswordHash = async (
  db: Executor,
  userId: string,
  checked: string | null,
  passwordHash: string,
): Promise<boolean> => {
  const updated = await db
    .update(users)
    .set({ passwordHash, updatedAt: sql`now()` })
    .where(and(eq(users.id, userId), sql`${users.passwordHash} IS NOT DISTINCT FROM ${checked}`));
  return updated.rowCount === 1;
};

export const deletePasswordResets = async (db: Executor, userId: string): Promise<void> => {
  await db.delete(passwordResets).where(eq(passwordResets.userId, userId));
};

/** Keeps the user's 20 newest devices. */
export const insertTrustedDevice = async (db: Executor, userId: string, tokenHash: Buffer): Promise<void> => {
  await db.insert(trustedDevices).values({ userId, tokenHash });
  await db.execute(
    sql`DELETE FROM trusted_devices WHERE user_id = ${userId} AND id NOT IN (
          SELECT id FROM trusted_devices WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT 20)`,
  );
};

/** The device belongs to the account with this e-mail and is younger than `DEVICE_DAYS`. */
export const deviceIsTrusted = async (db: Executor, email: string, tokenHash: Buffer): Promise<boolean> => {
  const { rows } = await db.execute<{ trusted: boolean }>(
    sql`SELECT EXISTS (
          SELECT 1 FROM trusted_devices d JOIN users u ON u.id = d.user_id
          WHERE d.token_hash = ${tokenHash} AND u.email = ${email}::text::citext
            AND d.created_at > now() - make_interval(days => ${DEVICE_DAYS})) AS trusted`,
  );
  return expectRow(rows).trusted;
};

export const deleteTrustedDevices = async (db: Executor, userId: string): Promise<void> => {
  await db.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
};

export const insertSession = async (
  db: Executor,
  userId: string,
  tokenHash: Buffer,
  expiresAt: Date,
): Promise<void> => {
  await db.insert(sessions).values({ userId, tokenHash, expiresAt: expiresAt.toISOString() });
};

export const deleteExpiredSessions = async (db: Executor, userId: string): Promise<void> => {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, sql`now()`)));
};

export const deleteSession = async (db: Executor, user: CurrentUser): Promise<void> => {
  await db.delete(sessions).where(and(eq(sessions.id, user.sessionId), eq(sessions.userId, user.id)));
};

/** Every session of the user except the one that made the request. */
export const deleteOtherSessions = async (db: Executor, user: CurrentUser): Promise<void> => {
  await db.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, user.sessionId)));
};

export const deleteAllSessions = async (db: Executor, userId: string): Promise<void> => {
  await db.delete(sessions).where(eq(sessions.userId, userId));
};

/** A live session's `last_seen_at` is refreshed in the same statement, at most every 10 minutes. */
export const findByToken = async (db: Executor, tokenHash: Buffer): Promise<CurrentUser | undefined> => {
  const { rows } = await db.execute<CurrentUser>(
    sql`WITH found AS (
          SELECT id, user_id FROM sessions WHERE token_hash = ${tokenHash} AND expires_at > now()),
        touched AS (
          UPDATE sessions s SET last_seen_at = now(), updated_at = now() FROM found
          WHERE s.id = found.id AND s.last_seen_at < now() - interval '10 minutes')
        SELECT user_id AS id, id AS "sessionId" FROM found`,
  );
  return rows[0];
};
