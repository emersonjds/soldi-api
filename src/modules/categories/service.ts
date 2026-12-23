import type { Database, Executor } from "../../shared/db/client.ts";
import { eraseMovements } from "../../shared/db/cofrinhos.ts";
import { AppError, checkNote } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { lockSettings } from "../settings/service.ts";
import {
  categoryHasBills,
  categoryHasCardEntries,
  checkCategoryRoom,
  checkCofrinhoRoom,
  checkCofrinhoStays,
  checkColor,
  checkDeadlineChange,
  checkGoal,
  checkIcon,
  checkKindChange,
  checkName,
  checkNotCardGroup,
  checkNotSavings,
  checkParent,
  checkPins,
  DEFAULT_ICON,
  duplicateName,
  type Held,
  isCofrinhoParent,
  lowestFreeColor,
  notPinnable,
  pickColor,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type { Category, CategoryKind, CategoryPins, CreateCategory, UpdateCategory } from "./schemas.ts";

export { isCofrinhoParent } from "./domain.ts";
export { findActive, savings } from "./repository.ts";

const active = async (db: Executor, userId: string, id: string, locked = false): Promise<Category> => {
  const category = await repository.findActive(db, userId, id, locked);
  if (category === undefined) throw AppError.notFound();
  return category;
};

export const sharedCategory = async (db: Executor, userId: string, id: string, active: boolean): Promise<Category> => {
  const category = await repository.findShared(db, userId, id, active);
  if (category === undefined) throw AppError.notFound();
  return category;
};

/** D43 */
export const cardGroup = async (db: Executor, userId: string): Promise<string> => {
  await repository.lockCardGroup(db, userId);
  const found = (await repository.findCardGroup(db, userId)) ?? (await repository.adoptCardGroup(db, userId));
  if (found !== undefined) return found;
  const color = pickColor(undefined, await repository.topColors(db, userId, ["bill"], null));
  const created = await repository.insertCardGroup(db, userId, color);
  if (created === undefined) {
    throw AppError.invalid(
      "category_id",
      "a subcategory or cofrinho named Cartão blocks the card group; pick a category",
    );
  }
  return created;
};

export const listCategories = (db: Executor, userId: string, includeSystem: boolean): Promise<Category[]> =>
  repository.listCategories(db, userId, includeSystem);

// D26: `categories_top_color_idx` is per kind; concurrent writes in two kinds can share a color.
const fitGroupColor = async (db: Executor, userId: string, parentId: string): Promise<void> => {
  const parent = await active(db, userId, parentId, true);
  const kinds = [...(await repository.childKinds(db, userId, parentId)), parent.kind];
  const taken = await repository.topColors(db, userId, kinds, parentId);
  if (!taken.includes(parent.color)) return;
  const color = lowestFreeColor(taken);
  if (color === undefined) return;
  await repository.setColor(db, userId, parentId, color);
  await repository.recolorChildren(db, userId, parentId, color);
};

/** Taken after the category rows, the order every other write follows (D58). */
const lockedCount = async (db: Executor, userId: string): Promise<Held> => {
  await lockSettings(db, userId);
  return repository.countHeld(db, userId);
};

export const createCategory = (db: Database, userId: string, input: CreateCategory): Promise<Category> => {
  const name = checkName(input.name);
  const note = input.note == null ? null : checkNote(input.note);
  const icon = input.icon ?? DEFAULT_ICON;
  checkIcon(icon);
  if (input.color != null) checkColor(input.color);
  return db.transaction(async (transaction) => {
    const parentId = input.parent_id ?? null;
    const parent = parentId === null ? undefined : await active(transaction, userId, parentId, true);
    if (parent !== undefined) checkParent(undefined, input.kind, false, parent);
    checkGoal({
      isCofrinho: isCofrinhoParent(parent),
      target: input.target ?? null,
      deadline: input.deadline ?? null,
      hasNote: note !== null,
    });
    const color =
      parent?.color ??
      pickColor(input.color ?? undefined, await repository.topColors(transaction, userId, [input.kind], null));
    const created = await repository.insertCategory(transaction, userId, {
      name,
      kind: input.kind,
      icon,
      color,
      parentId,
      target: input.target ?? null,
      deadline: input.deadline ?? null,
      note,
    });
    if (parentId !== null) await fitGroupColor(transaction, userId, parentId);
    const held = await lockedCount(transaction, userId);
    checkCategoryRoom(held);
    if (isCofrinhoParent(parent)) checkCofrinhoRoom(held);
    return parentId === null ? created : active(transaction, userId, created.id);
  });
};

/** D27, D26: a conta fixa created in between blocks nothing; bills lock no category row. */
const changeKind = async (db: Executor, userId: string, category: Category, kind: CategoryKind): Promise<void> => {
  const parent =
    category.parent_id === null ? undefined : await repository.findActive(db, userId, category.parent_id, true);
  checkKindChange(category, parent, kind);
  if (await repository.nameTaken(db, userId, category.id, kind)) throw duplicateName(kind, category.name);
  if (kind === "daily" && (await repository.hasBills(db, userId, category.id))) throw categoryHasBills();
  if (kind !== "daily" && (await repository.hasCardEntries(db, userId, category.id))) throw categoryHasCardEntries();
  if (category.parent_id !== null) {
    await repository.changeKind(db, userId, category.id, kind, null);
    return fitGroupColor(db, userId, category.parent_id);
  }
  const taken = await repository.topColors(db, userId, [kind], category.id);
  let color: string | null = null;
  if (taken.includes(category.color)) {
    const kinds = [...(await repository.childKinds(db, userId, category.id)), kind];
    color = pickColor(undefined, await repository.topColors(db, userId, kinds, category.id));
  }
  await repository.changeKind(db, userId, category.id, kind, color);
  if (color !== null) await repository.recolorChildren(db, userId, category.id, color);
};

export const updateCategory = (db: Database, userId: string, id: string, input: UpdateCategory): Promise<Category> => {
  const name = input.name == null ? undefined : checkName(input.name);
  const note = input.note == null ? input.note : checkNote(input.note);
  if (input.icon != null) checkIcon(input.icon);
  if (input.color != null) checkColor(input.color);
  return db.transaction(async (transaction) => {
    let category = await active(transaction, userId, id, true);
    if (input.deadline != null) checkDeadlineChange(category.deadline, input.deadline);
    if (input.kind != null && input.kind !== category.kind) {
      await changeKind(transaction, userId, category, input.kind);
      category = await active(transaction, userId, id);
    }
    // Crossing moves lock in opposite order; Postgres aborts one as a deadlock (500).
    if (input.parent_id !== undefined && input.parent_id !== category.parent_id && category.parent_id !== null) {
      checkCofrinhoStays(await repository.findActive(transaction, userId, category.parent_id));
    }
    if (input.parent_id != null) {
      checkNotSavings(category);
      checkNotCardGroup(category);
      const parent = await active(transaction, userId, input.parent_id);
      checkParent(id, category.kind, await repository.hasChildren(transaction, userId, id), parent);
      if (
        parent.is_savings &&
        category.parent_id !== input.parent_id &&
        (await repository.hasEntries(transaction, userId, id))
      ) {
        throw AppError.rule("category-has-entries", "A category with entries cannot become a cofrinho.");
      }
    }
    const parentId = input.parent_id === undefined ? category.parent_id : input.parent_id;
    const parent = parentId === null ? undefined : await repository.findActive(transaction, userId, parentId, true);
    let color: string | undefined;
    if (parent !== undefined) {
      color = parent.color;
    } else if (parentId === null && (input.color != null || category.parent_id !== null)) {
      const kinds = [...(await repository.childKinds(transaction, userId, id)), category.kind];
      color = pickColor(input.color ?? undefined, await repository.topColors(transaction, userId, kinds, id));
    }
    const cofrinho = isCofrinhoParent(parent);
    checkGoal({
      isCofrinho: cofrinho,
      target: input.target ?? null,
      deadline: input.deadline ?? null,
      hasNote: typeof note === "string",
    });
    const goal = cofrinho
      ? { target: input.target, deadline: input.deadline, note }
      : { target: null, deadline: null, note: null };
    const updated = await repository.updateCategory(transaction, userId, id, {
      name,
      icon: input.icon ?? undefined,
      color,
      parentId: input.parent_id,
      ...goal,
    });
    if (updated === undefined) throw AppError.notFound();
    if (updated.parent_id === null && color !== undefined) {
      await repository.recolorChildren(transaction, userId, id, updated.color);
    }
    if (input.parent_id == null) return updated;
    await fitGroupColor(transaction, userId, input.parent_id);
    if (cofrinho && category.parent_id !== input.parent_id) checkCofrinhoRoom(await lockedCount(transaction, userId));
    return active(transaction, userId, id);
  });
};

export const archiveCategory = (db: Database, userId: string, id: string): Promise<void> =>
  db.transaction(async (transaction) => {
    const category = await active(transaction, userId, id);
    checkNotSavings(category);
    const parent =
      category.parent_id === null ? undefined : await repository.findActive(transaction, userId, category.parent_id);
    if (isCofrinhoParent(parent)) {
      // D58: row, settings, then entry lock.
      await active(transaction, userId, id, true);
      const { opening_date: opening } = await lockSettings(transaction, userId);
      await eraseMovements(transaction, userId, id, opening, todaySaoPaulo());
    }
    if (!(await repository.archiveCategory(transaction, userId, id))) throw AppError.notFound();
  });

export const pins = async (db: Executor, userId: string): Promise<CategoryPins> => ({
  category_ids: await repository.pins(db, userId),
});

export const setPins = (db: Database, userId: string, ids: string[]): Promise<CategoryPins> => {
  checkPins(ids);
  return db.transaction(async (transaction) => {
    await repository.lockPins(transaction, userId);
    if ((await repository.countPinnable(transaction, userId, ids)) !== ids.length) throw notPinnable();
    await repository.setPins(transaction, userId, ids);
    return { category_ids: ids };
  });
};
