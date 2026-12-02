import type { Database, Executor } from "../../shared/db/client.ts";
import { lockEntries } from "../../shared/db/locks.ts";
import { AppError, toAppError } from "../../shared/http/problem.ts";
import { Money } from "../../shared/money/money.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { sharedCategory } from "../categories/service.ts";
import { checkNeverNegative, checkResgateDate, lowestDays } from "../cofrinhos/service.ts";
import { getSettings } from "../settings/service.ts";
import {
  check,
  checkKind,
  checkRepeatable,
  faturaDue,
  faturaPaid,
  firstOf,
  MAX_ENTRIES,
  monthEnd,
  parseMonth,
  period,
  quotaReached,
  seriesNotPorted,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type { CreateTransaction, Scope, Transaction, UpdateTransaction } from "./schemas.ts";

/** ponytail: open series do not grow on read until SOL-211 ports `extend_open_series` (D36). */
export const listTransactions = (
  db: Executor,
  userId: string,
  month: string,
  categoryId: string | null,
): Promise<Transaction[]> => {
  const first = parseMonth(month);
  return repository.listEntries(db, userId, first, monthEnd(first), categoryId);
};

/**
 * SOL-137: refuses `adding` entries that would take the user past `MAX_ENTRIES`. Holds the user's entry lock until
 * the transaction ends, so concurrent creates count in turn.
 */
export const checkRoom = async (db: Executor, userId: string, adding: number): Promise<void> => {
  await lockEntries(db, userId);
  if ((await repository.countPeriod(db, userId, null)) + adding > MAX_ENTRIES) throw quotaReached();
};

export const countTransactions = (db: Executor, userId: string, text: string): Promise<number> =>
  repository.countPeriod(db, userId, period(text));

/** SOL-67: takes the series locks in `series_id` order before any row lock (D19/D20). */
export const deletePeriod = (db: Database, userId: string, text: string): Promise<number> => {
  const range = period(text);
  return db.transaction(async (transaction) => {
    for (const seriesId of await repository.periodSeries(transaction, userId, range)) {
      await repository.lockSeries(transaction, seriesId);
    }
    const today = todaySaoPaulo();
    const { opening_date: opening } = await getSettings(transaction, userId);
    const before = await lowestDays(transaction, userId, opening, today);
    const deleted = await repository.deletePeriod(transaction, userId, range);
    await checkNeverNegative(transaction, userId, opening, today, before);
    return deleted;
  });
};

/** The opening date, read under the settings row lock the D58 checks share. */
const checkOpening = async (db: Executor, userId: string, date: string): Promise<string> => {
  const { opening_date: opening } = await getSettings(db, userId);
  if (date < opening) throw AppError.rule("before-opening-date", "The date is before the opening date.");
  return opening;
};

/** D30b: refuses when a spend on the card dated one of `dates` lands in a paid fatura. */
const checkFaturaOpen = async (
  db: Executor,
  userId: string,
  cardId: string | null | undefined,
  dates: string[],
): Promise<void> => {
  if (cardId == null) return;
  const card = await repository.findAnyCard(db, userId, cardId);
  if (card === undefined) return;
  const months = dates.map((date) => firstOf(faturaDue(date, card.closing_day, card.due_day)));
  if (await repository.paidIn(db, userId, cardId, months)) throw faturaPaid();
};

/** D28: one of the caller's unarchived cards. */
const checkCard = async (db: Executor, userId: string, cardId: string): Promise<void> => {
  if (!(await repository.cardIsLive(db, userId, cardId))) {
    throw AppError.invalid("card_id", "must be one of your cards");
  }
};

/** SOL-102: a deleted cofrinho's deposits and resgates are read-only. */
const checkCofrinhoActive = async (db: Executor, userId: string, id: string): Promise<void> => {
  if (await repository.movesArchivedCofrinho(db, userId, id)) {
    throw AppError.rule(
      "archived-cofrinho",
      "This cofrinho was deleted; its deposits and resgates can no longer change.",
    );
  }
};

/** The entry, its series locked first when it has one; `scope` past `this` on a series member waits for SOL-211. */
const lockedEntry = async (db: Executor, userId: string, id: string, scope: Scope): Promise<Transaction> => {
  let current = await repository.findEntry(db, userId, id);
  if (current?.series != null) {
    await repository.lockSeries(db, current.series.id);
    current = await repository.findEntry(db, userId, id);
  }
  if (current === undefined) throw AppError.notFound();
  if (current.series != null && scope !== "this") throw seriesNotPorted();
  await checkCofrinhoActive(db, userId, id);
  return current;
};

/** The one unique index on entries holds a bill to one payment a month. */
const paidOnce = (error: unknown): never => {
  const appError = toAppError(error);
  if (appError.problem.status === 409) {
    throw AppError.conflict("bill-already-paid", "This bill is already paid this month.");
  }
  throw appError;
};

export const createTransaction = (db: Database, userId: string, body: CreateTransaction): Promise<Transaction> => {
  const input = check(body);
  return db.transaction(async (transaction) => {
    const category = await sharedCategory(transaction, userId, input.category_id, true);
    checkKind(input.kind, category);
    if (input.card_id != null) await checkCard(transaction, userId, input.card_id);
    await checkOpening(transaction, userId, input.date);
    if (input.repeat_months != null || input.installments != null || input.open_ended === true) {
      throw seriesNotPorted();
    }
    await checkRoom(transaction, userId, 1);
    await checkFaturaOpen(transaction, userId, input.card_id, [input.date]);
    const id = await repository.insertEntry(transaction, userId, input);
    const created = await repository.findEntry(transaction, userId, id);
    if (created === undefined) throw AppError.notFound();
    return created;
  });
};

/** R6 for one entry: absent fields stay; `null` clears `note` and `card_id`. */
export const updateTransaction = (
  db: Database,
  userId: string,
  id: string,
  scope: Scope,
  patch: UpdateTransaction,
): Promise<Transaction> =>
  db.transaction(async (transaction) => {
    const current = await lockedEntry(transaction, userId, id, scope);
    if (current.series != null && patch.repeat_every != null && patch.repeat_every !== current.series.every) {
      throw AppError.invalid("repeat_every", "a series keeps its step");
    }
    if (patch.repeat_months != null || patch.open_ended != null) checkRepeatable(current);
    if (patch.repeat_months != null && current.series?.open_ended === true) {
      throw AppError.invalid("repeat_months", "an open series has no length; stop it instead");
    }
    if (current.recurring_bill_id !== null && patch.kind != null && patch.kind !== current.kind) {
      throw AppError.invalid("kind", "a conta fixa payment stays a Saída");
    }
    const today = todaySaoPaulo();
    const category = await sharedCategory(
      transaction,
      userId,
      patch.category_id ?? current.category.id,
      patch.category_id != null,
    );
    const next = check({
      date: patch.date ?? current.date,
      amount: patch.amount ?? current.amount,
      kind: patch.kind ?? current.kind,
      category_id: category.id,
      note: patch.note === undefined ? current.note : patch.note,
      repeat_months: patch.repeat_months,
      repeat_every: current.series === null ? patch.repeat_every : null,
      open_ended: patch.open_ended === true,
      card_id: patch.card_id === undefined ? current.card_id : patch.card_id,
    });
    checkKind(next.kind, category);
    const cardId = next.card_id ?? null;
    // `open_ended: true` on an open series is a no-op, except on a card, where the series' growth is checked (D28).
    const alreadyOpen = current.series?.open_ended === true;
    if (
      next.repeat_months != null ||
      (next.open_ended === true && !(alreadyOpen && cardId === null)) ||
      (patch.open_ended === false && alreadyOpen)
    ) {
      throw seriesNotPorted();
    }
    // D28: an entry keeps a since-archived card; a new one must be live.
    if (cardId !== null && cardId !== current.card_id) await checkCard(transaction, userId, cardId);
    const opening = await checkOpening(transaction, userId, next.date);
    if (current.cofrinho_id !== null) checkResgateDate(next.date, today);
    // D30b: when the amount, date or card changes, against its own card and the one it ends on.
    if (!new Money(next.amount).eq(current.amount) || cardId !== current.card_id || next.date !== current.date) {
      await checkFaturaOpen(transaction, userId, current.card_id, [current.date]);
      await checkFaturaOpen(transaction, userId, cardId, [next.date]);
    }
    const before = await lowestDays(transaction, userId, opening, today);
    const updated = await repository.updateEntry(transaction, userId, id, next).catch(paidOnce);
    if (!updated) throw AppError.notFound();
    await checkNeverNegative(transaction, userId, opening, today, before);
    const saved = await repository.findEntry(transaction, userId, id);
    if (saved === undefined) throw AppError.notFound();
    return saved;
  });

export const deleteTransaction = (db: Database, userId: string, id: string, scope: Scope): Promise<void> =>
  db.transaction(async (transaction) => {
    const current = await lockedEntry(transaction, userId, id, scope);
    const today = todaySaoPaulo();
    const { opening_date: opening } = await getSettings(transaction, userId);
    const before = await lowestDays(transaction, userId, opening, today);
    await checkFaturaOpen(transaction, userId, current.card_id, [current.date]);
    await repository.deleteEntry(transaction, userId, id);
    await checkNeverNegative(transaction, userId, opening, today, before);
  });
