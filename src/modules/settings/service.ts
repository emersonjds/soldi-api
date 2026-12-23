import type { Database, Executor } from "../../shared/db/client.ts";
import { checkNeverNegative, lowestDays } from "../../shared/db/cofrinhos.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { apply, suggest, suggestionWindow } from "./domain.ts";
import * as repository from "./repository.ts";
import type { Settings, Suggestion, UpdateSettings } from "./schemas.ts";

export const getSettings = (db: Executor, userId: string): Promise<Settings> => repository.findSettings(db, userId);

/** The row lock every write that reads the opening date takes (D58). */
export const lockSettings = (db: Executor, userId: string): Promise<Settings> => repository.lockSettings(db, userId);

/** R-S: the pre-fill for the Diário previsto, or none (R-S3, X2). */
export const suggestion = async (db: Executor, userId: string): Promise<Suggestion | null> => {
  const { opening_date: opening } = await repository.findSettings(db, userId);
  const window = suggestionWindow(todaySaoPaulo(), opening);
  if (window === undefined) return null;
  return suggest(await repository.cashDaily(db, userId, ...window), ...window);
};

/** Onboarding's patch inside the caller's transaction; no D58 check. */
export const applySettings = async (db: Executor, userId: string, patch: UpdateSettings): Promise<void> => {
  await repository.updateSettings(db, userId, apply(await repository.lockSettings(db, userId), patch));
};

/** D58: a later opening date can drop a deposit a resgate spent. */
export const updateSettings = (db: Database, userId: string, patch: UpdateSettings): Promise<Settings> =>
  db.transaction(async (transaction) => {
    const current = await repository.lockSettings(transaction, userId);
    const next = apply(current, patch);
    const today = todaySaoPaulo();
    const before = await lowestDays(transaction, userId, current.opening_date, today);
    const saved = await repository.updateSettings(transaction, userId, next);
    await checkNeverNegative(transaction, userId, saved.opening_date, today, before);
    return saved;
  });
