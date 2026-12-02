import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";

import type { CurrentUser } from "../../shared/auth/auth.ts";
import type { Executor } from "../../shared/db/client.ts";
import { passwordResets, sessions, settings, trustedDevices, users } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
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

/** From `settings::repo::insert_defaults`; SOL-208 owns the settings table and may move it. */
export const insertDefaultSettings = async (db: Executor, userId: string): Promise<void> => {
  await db.insert(settings).values({ userId, openingDate: todaySaoPaulo() });
};

/** D29: the owner's standard; top-levels with a fixed color, unique across all outflow. */
const TOPS = [
  ["Salário", "income", "briefcase", "cat-11"],
  ["Extra", "income", "sparkles", "cat-12"],
  ["Reembolso", "income", "undo-2", "cat-1"],
  ["Alimentação", "daily", "utensils", "cat-1"],
  ["Gasto", "daily", "wallet", "cat-2"],
  ["Transporte", "daily", "bus", "cat-3"],
  ["Saúde", "bill", "heart-pulse", "cat-4"],
  ["Lazer", "daily", "gamepad-2", "cat-5"],
  ["Casa", "bill", "home", "cat-6"],
  ["Educação", "bill", "graduation-cap", "cat-7"],
  ["Veículo", "bill", "car", "cat-8"],
  ["Cartão", "bill", "credit-card", "cat-9"],
  ["Assinaturas", "bill", "repeat", "cat-10"],
  ["Família", "daily", "users", "cat-12"],
] as const;

/** D43: the seeded name of the account's card group. */
const CARD_GROUP = "Cartão";

/** The savings categories (SOL-20), seeded after the top-levels. */
const SAVINGS = [
  ["Economia", "bill", "cat-13"],
  ["Resgate", "income", "cat-2"],
] as const;

/** Subcategories by parent name; they wear the parent's color. */
const CHILDREN = [
  ["Alimentação", "Mercado", "daily", "shopping-cart"],
  ["Alimentação", "Comer fora", "daily", "utensils-crossed"],
  ["Alimentação", "iFood", "daily", "bike"],
  ["Transporte", "Uber", "daily", "car-taxi-front"],
  ["Transporte", "Combustível", "daily", "fuel"],
  ["Saúde", "Plano de saúde", "bill", "shield-plus"],
  ["Saúde", "Farmácia", "daily", "pill"],
  ["Saúde", "Consultas", "daily", "stethoscope"],
  ["Lazer", "Viagem", "daily", "plane"],
  ["Casa", "Aluguel", "bill", "key-round"],
  ["Casa", "Financiamento", "bill", "landmark"],
  ["Casa", "Condomínio", "bill", "building-2"],
  ["Casa", "Luz", "bill", "zap"],
  ["Casa", "Água", "bill", "droplets"],
  ["Casa", "Internet", "bill", "wifi"],
  ["Casa", "Gás", "bill", "flame"],
  ["Educação", "Escola", "bill", "school"],
  ["Educação", "Cursos", "bill", "book-open"],
  ["Educação", "Material", "daily", "pencil"],
  ["Veículo", "Parcela", "bill", "receipt"],
  ["Veículo", "Seguro", "bill", "shield"],
  ["Veículo", "IPVA", "bill", "file-text"],
  ["Família", "Pets", "daily", "paw-print"],
  ["Família", "Presentes", "daily", "gift"],
  ["Família", "Mesada", "bill", "hand-coins"],
] as const;

/** A JavaScript array bound as one PostgreSQL array parameter, not spread into a list. */
const texts = (values: readonly string[]) => sql`${sql.param(values)}::text[]`;
const bools = (values: readonly boolean[]) => sql`${sql.param(values)}::bool[]`;

/** From `categories::repo::seed` with `categories::domain::defaults()`; SOL-209 owns the categories table and may move it. */
export const insertDefaultCategories = async (db: Executor, userId: string): Promise<void> => {
  const tops = [
    ...TOPS.map(([name, kind, icon, color]) => ({ name, kind, icon, color, savings: false })),
    ...SAVINGS.map(([name, kind, color]) => ({ name, kind, icon: "piggy-bank", color, savings: true })),
  ];
  const names = texts(tops.map((top) => top.name));
  const kinds = texts(tops.map((top) => top.kind));
  const icons = texts(tops.map((top) => top.icon));
  const colors = texts(tops.map((top) => top.color));
  const savings = bools(tops.map((top) => top.savings));
  const cardGroups = bools(tops.map((top) => top.name === CARD_GROUP));
  await db.execute(
    sql`INSERT INTO categories (user_id, name, kind, icon, color, is_savings, is_card_group)
        SELECT ${userId}::uuid, * FROM UNNEST(${names}, ${kinds}, ${icons}, ${colors}, ${savings}, ${cardGroups})`,
  );
  const parents = texts(CHILDREN.map(([parent]) => parent));
  const childNames = texts(CHILDREN.map(([, name]) => name));
  const childKinds = texts(CHILDREN.map(([, , kind]) => kind));
  const childIcons = texts(CHILDREN.map(([, , , icon]) => icon));
  await db.execute(
    sql`INSERT INTO categories (user_id, name, kind, icon, color, parent_id)
        SELECT ${userId}::uuid, s.name, s.kind, s.icon, p.color, p.id
        FROM UNNEST(${parents}, ${childNames}, ${childKinds}, ${childIcons}) AS s (parent, name, kind, icon)
        JOIN categories p ON p.user_id = ${userId} AND p.parent_id IS NULL AND p.name = s.parent`,
  );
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
