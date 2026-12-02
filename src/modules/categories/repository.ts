import { and, eq, isNotNull, isNull, ne, type SQL, sql } from "drizzle-orm";

import type { Executor } from "../../shared/db/client.ts";
import { categories } from "../../shared/db/schema.ts";
import { expectRow } from "../../shared/http/problem.ts";
import { CARD_GROUP } from "./domain.ts";
import type { Category, CategoryKind } from "./schemas.ts";

const categoryColumns = {
  id: categories.id,
  name: categories.name,
  kind: sql<CategoryKind>`${categories.kind}`,
  icon: categories.icon,
  color: categories.color,
  parent_id: categories.parentId,
  is_savings: categories.isSavings,
  is_card_group: categories.isCardGroup,
  target: categories.target,
  deadline: categories.deadline,
};

const uuids = (values: readonly string[]) => sql`${sql.param(values)}::uuid[]`;
const texts = (values: readonly string[]) => sql`${sql.param(values)}::text[]`;

const exists = async (db: Executor, query: SQL): Promise<boolean> => {
  const { rows } = await db.execute<{ exists: boolean }>(sql`SELECT EXISTS (${query}) AS exists`);
  return rows[0]?.exists === true;
};

/**
 * Active categories: income, then bills, then daily; within a kind by parent name, each parent followed by its
 * subcategories by name. A subcategory of another kind than its parent sits in its own kind's section. `Resgate`
 * only with `includeSystem`.
 */
export const listCategories = async (db: Executor, userId: string, includeSystem: boolean): Promise<Category[]> => {
  const { rows } = await db.execute<Category>(sql`
    SELECT c.id, c.name, c.kind, c.icon, c.color, c.parent_id, c.is_savings, c.is_card_group, c.target,
           c.deadline::text AS deadline
    FROM categories c LEFT JOIN categories p ON p.user_id = c.user_id AND p.id = c.parent_id
    WHERE c.user_id = ${userId} AND c.archived_at IS NULL AND p.archived_at IS NULL
      AND (${includeSystem}::boolean OR NOT (c.is_savings AND c.kind = 'income'))
    ORDER BY array_position(ARRAY['income', 'bill', 'daily'], c.kind),
             lower(COALESCE(p.name, c.name)), COALESCE(p.id, c.id),
             c.parent_id IS NOT NULL, lower(c.name), c.id`);
  return rows;
};

/**
 * The user's active category; `locked` takes `FOR NO KEY UPDATE`, so a concurrent child create, move or recolor of
 * this parent waits, and a later recolor of it cannot deadlock on a share lock.
 */
export const findActive = async (
  db: Executor,
  userId: string,
  id: string,
  locked = false,
): Promise<Category | undefined> => {
  const query = db
    .select(categoryColumns)
    .from(categories)
    .where(and(eq(categories.userId, userId), eq(categories.id, id), isNull(categories.archivedAt)));
  const [row] = locked ? await query.for("no key update") : await query;
  return row;
};

/** The user's `Economia` (`bill`) or `Resgate` (`income`). */
export const savings = async (db: Executor, userId: string, kind: CategoryKind): Promise<Category> =>
  expectRow(
    await db
      .select(categoryColumns)
      .from(categories)
      .where(and(eq(categories.userId, userId), eq(categories.kind, kind), eq(categories.isSavings, true))),
  );

/** The user's category, archived too unless `active`, share-locked so a concurrent kind change finishes first. */
export const findShared = async (
  db: Executor,
  userId: string,
  id: string,
  active: boolean,
): Promise<Category | undefined> => {
  const [row] = await db
    .select(categoryColumns)
    .from(categories)
    .where(
      and(eq(categories.userId, userId), eq(categories.id, id), active ? isNull(categories.archivedAt) : undefined),
    )
    .for("share");
  return row;
};

export const hasChildren = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM categories WHERE user_id = ${userId} AND parent_id = ${id} AND archived_at IS NULL`);

export const hasEntries = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM transactions WHERE user_id = ${userId} AND category_id = ${id}`);

/**
 * D26: colors of the user's active top-levels that show in any of `kinds` (own kind or an active subcategory's),
 * `except` left out both as a top-level and as a subcategory.
 */
export const topColors = async (
  db: Executor,
  userId: string,
  kinds: CategoryKind[],
  except: string | null,
): Promise<string[]> => {
  const { rows } = await db.execute<{ color: string }>(sql`
    SELECT c.color FROM categories c
    WHERE c.user_id = ${userId} AND c.parent_id IS NULL AND c.archived_at IS NULL
      AND c.id IS DISTINCT FROM ${except}::uuid
      AND (c.kind = ANY(${texts(kinds)}) OR EXISTS (
           SELECT 1 FROM categories s
           WHERE s.user_id = ${userId} AND s.parent_id = c.id AND s.archived_at IS NULL
             AND s.id IS DISTINCT FROM ${except}::uuid AND s.kind = ANY(${texts(kinds)})))`);
  return rows.map((row) => row.color);
};

/** The kinds of the category's active subcategories. */
export const childKinds = async (db: Executor, userId: string, id: string): Promise<CategoryKind[]> => {
  const { rows } = await db.execute<{ kind: CategoryKind }>(sql`
    SELECT DISTINCT kind FROM categories WHERE user_id = ${userId} AND parent_id = ${id} AND archived_at IS NULL`);
  return rows.map((row) => row.kind);
};

export const setColor = async (db: Executor, userId: string, id: string, color: string): Promise<void> => {
  await db
    .update(categories)
    .set({ color, updatedAt: sql`now()` })
    .where(and(eq(categories.userId, userId), eq(categories.id, id)));
};

/** Archived subcategories included. */
export const recolorChildren = async (db: Executor, userId: string, parentId: string, color: string): Promise<void> => {
  await db
    .update(categories)
    .set({ color, updatedAt: sql`now()` })
    .where(and(eq(categories.userId, userId), eq(categories.parentId, parentId), ne(categories.color, color)));
};

export type NewCategory = {
  name: string;
  kind: CategoryKind;
  icon: string;
  color: string;
  parentId: string | null;
  target: string | null;
  deadline: string | null;
  note: string | null;
};

export const insertCategory = async (db: Executor, userId: string, created: NewCategory): Promise<Category> =>
  expectRow(
    await db
      .insert(categories)
      .values({ userId, ...created })
      .returning(categoryColumns),
  );

/** `undefined` fields stay as they are; `null` clears the nullable ones. */
export type CategoryChange = {
  name?: string | undefined;
  icon?: string | undefined;
  color?: string | undefined;
  parentId?: string | null | undefined;
  target?: string | null | undefined;
  deadline?: string | null | undefined;
  note?: string | null | undefined;
};

/** `undefined` when no active category of the user has this id. */
export const updateCategory = async (
  db: Executor,
  userId: string,
  id: string,
  change: CategoryChange,
): Promise<Category | undefined> => {
  const [row] = await db
    .update(categories)
    .set({
      ...(change.name !== undefined && { name: change.name }),
      ...(change.icon !== undefined && { icon: change.icon }),
      ...(change.color !== undefined && { color: change.color }),
      ...(change.parentId !== undefined && { parentId: change.parentId }),
      ...(change.target !== undefined && { target: change.target }),
      ...(change.deadline !== undefined && { deadline: change.deadline }),
      ...(change.note !== undefined && { note: change.note }),
      updatedAt: sql`now()`,
    })
    .where(and(eq(categories.userId, userId), eq(categories.id, id), isNull(categories.archivedAt)))
    .returning(categoryColumns);
  return row;
};

/** Archives the category with its subcategories in one statement; false when no active category of the user has this id. */
export const archiveCategory = async (db: Executor, userId: string, id: string): Promise<boolean> => {
  const { rows } = await db.execute<{ archived: boolean }>(sql`
    WITH parent AS (
        UPDATE categories SET archived_at = now(), updated_at = now()
        WHERE user_id = ${userId} AND id = ${id} AND archived_at IS NULL
        RETURNING id),
      children AS (
        UPDATE categories SET archived_at = now(), updated_at = now()
        WHERE user_id = ${userId} AND parent_id IN (SELECT id FROM parent) AND archived_at IS NULL)
    SELECT EXISTS (SELECT 1 FROM parent) AS archived`);
  return rows[0]?.archived === true;
};

/** Whether an active category of `kind` other than `id` already has the category's name. */
export const nameTaken = (db: Executor, userId: string, id: string, kind: CategoryKind): Promise<boolean> =>
  exists(
    db,
    sql`SELECT 1 FROM categories other, categories this
        WHERE this.user_id = ${userId} AND this.id = ${id}
          AND other.user_id = ${userId} AND other.id <> ${id} AND other.kind = ${kind}
          AND lower(other.name) = lower(this.name) AND other.archived_at IS NULL`,
  );

/** Whether an unarchived conta fixa, active or paused, points at the category itself. */
export const hasBills = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(
    db,
    sql`SELECT 1 FROM recurring_bills WHERE user_id = ${userId} AND category_id = ${id} AND archived_at IS NULL`,
  );

/** D28: whether any entry of the category itself sits on a card. */
export const hasCardEntries = (db: Executor, userId: string, id: string): Promise<boolean> =>
  exists(db, sql`SELECT 1 FROM transactions WHERE user_id = ${userId} AND category_id = ${id} AND card_id IS NOT NULL`);

/**
 * Moves the category and every entry of its own to `kind`, wearing `color` when given; its subcategories keep theirs.
 * Kind and color change in one row write so the per-kind color index never sees the old color in the new kind.
 */
export const changeKind = async (
  db: Executor,
  userId: string,
  id: string,
  kind: CategoryKind,
  color: string | null,
): Promise<void> => {
  await db.execute(sql`
    WITH moved AS (
        UPDATE categories SET kind = ${kind}, color = COALESCE(${color}, color), updated_at = now()
        WHERE user_id = ${userId} AND id = ${id}
        RETURNING id)
    UPDATE transactions SET kind = ${kind}, updated_at = now()
    WHERE user_id = ${userId} AND category_id IN (SELECT id FROM moved)`);
};

/** The caller's active top-level pins by rank; archived or re-parented ones keep a stale rank until the next `setPins`. */
export const pins = async (db: Executor, userId: string): Promise<string[]> => {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.userId, userId),
        isNotNull(categories.pinRank),
        isNull(categories.parentId),
        isNull(categories.archivedAt),
      ),
    )
    .orderBy(categories.pinRank);
  return rows.map((row) => row.id);
};

/** Serializes one user's pin writes until the transaction ends. */
export const lockPins = async (db: Executor, userId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('pins:' || ${userId}::text, 0))`);
};

export const countPinnable = async (db: Executor, userId: string, ids: string[]): Promise<number> => {
  const { rows } = await db.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM categories
    WHERE user_id = ${userId} AND id = ANY(${uuids(ids)}) AND parent_id IS NULL AND archived_at IS NULL
      AND NOT (kind = 'income' AND is_savings)`);
  return Number(rows[0]?.count);
};

export const setPins = async (db: Executor, userId: string, ids: string[]): Promise<void> => {
  await db
    .update(categories)
    .set({ pinRank: null })
    .where(and(eq(categories.userId, userId), isNotNull(categories.pinRank)));
  await db.execute(sql`
    UPDATE categories c SET pin_rank = p.rank::smallint
    FROM UNNEST(${uuids(ids)}) WITH ORDINALITY AS p (id, rank)
    WHERE c.user_id = ${userId} AND c.id = p.id`);
};

/** Serializes one user's card-group lookups until the transaction ends: concurrent first cards share one group. */
export const lockCardGroup = async (db: Executor, userId: string): Promise<void> => {
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('card-group:' || ${userId}::text, 0))`);
};

const firstId = (rows: { id: string }[]): string | undefined => rows[0]?.id;

export const findCardGroup = async (db: Executor, userId: string): Promise<string | undefined> => {
  const { rows } = await db.execute<{ id: string }>(
    sql`SELECT id FROM categories WHERE user_id = ${userId} AND is_card_group AND archived_at IS NULL`,
  );
  return firstId(rows);
};

/** D43: flags the active top-level `bill` named `Cartão` as the card group. */
export const adoptCardGroup = async (db: Executor, userId: string): Promise<string | undefined> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE categories SET is_card_group = true, updated_at = now()
    WHERE user_id = ${userId} AND kind = 'bill' AND lower(name) = lower(${CARD_GROUP})
      AND parent_id IS NULL AND archived_at IS NULL
    RETURNING id`);
  return firstId(rows);
};

/**
 * D43: a new top-level `Cartão` flagged as the card group, or a top-level `bill` of that name created since
 * `adoptCardGroup` flagged in its place; none when a subcategory holds the name.
 */
export const insertCardGroup = async (db: Executor, userId: string, color: string): Promise<string | undefined> => {
  const { rows } = await db.execute<{ id: string }>(sql`
    INSERT INTO categories (user_id, name, kind, icon, color, is_card_group)
    VALUES (${userId}, ${CARD_GROUP}, 'bill', 'credit-card', ${color}, true)
    ON CONFLICT (user_id, kind, (lower(name))) WHERE archived_at IS NULL
    DO UPDATE SET is_card_group = true, updated_at = now()
    WHERE categories.parent_id IS NULL
    RETURNING id`);
  return firstId(rows);
};
