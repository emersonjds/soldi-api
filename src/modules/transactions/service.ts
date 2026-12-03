import { randomUUID } from "node:crypto";

import { monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import { cardIsLive, checkFaturaOpen, faturaIsPaid } from "../../shared/db/cards.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { checkNeverNegative, checkResgateDate, lowestDays } from "../../shared/db/cofrinhos.ts";
import { lockEntries } from "../../shared/db/locks.ts";
import { AppError, toAppError } from "../../shared/http/problem.ts";
import { Money } from "../../shared/money/money.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { sharedCategory } from "../categories/service.ts";
import { getSettings } from "../settings/service.ts";
import {
  alreadyRepeated,
  check,
  checkKind,
  checkMove,
  checkPlainCategory,
  checkRepeatable,
  checkSeriesLength,
  copyOf,
  growthDates,
  installmentAmounts,
  MAX_ENTRIES,
  moved,
  openDates,
  openUntil,
  period,
  periodStart,
  quotaReached,
  repeatDates,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type { CreateTransaction, RepeatEvery, Scope, Transaction, UpdateTransaction } from "./schemas.ts";

export {
  cannotBecomeBill,
  check as checkEntry,
  checkConvertible,
  checkSeriesConvertible,
  MAX_ENTRIES,
  openUntil,
  seriesSharedMonth,
} from "./domain.ts";
export {
  countPeriod,
  deletePayment,
  findEntry,
  insertAutoPayments,
  insertEntry,
  linkBill,
  linkSeries,
  listEntries,
  lockSeries,
  movements,
  seriesBlockers,
} from "./repository.ts";

/** D30b: refuses when the fatura of any `[card, date]` is paid; one check per card, in card order. */
const checkFaturasOpen = async (db: Executor, userId: string, spends: [string | null, string][]): Promise<void> => {
  const byCard = new Map<string, string[]>();
  for (const [cardId, date] of spends) {
    if (cardId !== null) byCard.set(cardId, [...(byCard.get(cardId) ?? []), date]);
  }
  for (const cardId of [...byCard.keys()].sort()) await checkFaturaOpen(db, userId, cardId, byCard.get(cardId) ?? []);
};

/**
 * D36: grows the user's open series through `until`, copying each one's last member under its lock.
 * ponytail: growth stops before the first paid fatura, one query per dropped date (as Rust).
 */
export const extendOpenSeries = async (db: Database, userId: string, until: string): Promise<void> => {
  const behind = await repository.openSeriesBehind(db, userId, until);
  if (behind.length === 0 || (await repository.countPeriod(db, userId, null)) >= MAX_ENTRIES) return;
  for (const id of behind) {
    await db.transaction(async (transaction) => {
      const series = (await repository.findEntry(transaction, userId, id))?.series;
      if (series == null) return;
      await repository.lockSeries(transaction, series.id);
      await lockEntries(transaction, userId);
      const end = await repository.seriesEnd(transaction, userId, series.id);
      // Re-read under the locks: a concurrent read may have grown it, Parar série closed it, or a cofrinho delete
      // erased its last member (D57).
      const last = await repository.findEntry(transaction, userId, id);
      if (last?.series?.open_ended !== true) return;
      const held = await repository.countPeriod(transaction, userId, null);
      const dates = openDates(series.every, end, until).slice(0, Math.max(MAX_ENTRIES - held, 0));
      while (await faturaIsPaid(transaction, userId, last.card_id, dates)) dates.pop();
      if (dates.length === 0) return;
      const amounts = dates.map(() => last.amount);
      await repository.insertCopies(transaction, userId, copyOf(last), series.id, series.every, dates, amounts);
    });
  }
};

export const listTransactions = async (
  db: Database,
  userId: string,
  month: string,
  categoryId: string | null,
): Promise<Transaction[]> => {
  const first = parseMonth(month);
  const to = monthEnd(first);
  await extendOpenSeries(db, userId, openUntil(todaySaoPaulo(), to));
  return repository.listEntries(db, userId, first, to, categoryId, null);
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
export const checkOpening = async (db: Executor, userId: string, date: string): Promise<string> => {
  const { opening_date: opening } = await getSettings(db, userId);
  if (date < opening) throw AppError.rule("before-opening-date", "The date is before the opening date.");
  return opening;
};

/** D28: one of the caller's unarchived cards. */
const checkCard = async (db: Executor, userId: string, cardId: string): Promise<void> => {
  if (!(await cardIsLive(db, userId, cardId))) {
    throw AppError.invalid("card_id", "must be one of your cards");
  }
};

/** Before any member. */
const SERIES_FLOOR = "0001-01-01";

type Reach = { seriesId: string; from: string };

/** D33: the series a change or a deletion reaches and the first date it reaches: `this` none, `following` this entry's date on, `all` every member. */
const reachOf = (scope: Scope, current: Transaction): Reach | null => {
  if (current.series == null || scope === "this") return null;
  return { seriesId: current.series.id, from: scope === "all" ? SERIES_FLOOR : current.date };
};

/** Where a move fetches the reached members from. */
const fetchFrom = (scope: Scope, every: RepeatEvery, date: string): string =>
  scope === "all" ? SERIES_FLOOR : periodStart(every, date);

/** The entry, its series locked first when it has one; SOL-102 refuses any archived-cofrinho member the scope reaches. */
const lockedEntry = async (db: Executor, userId: string, id: string, scope: Scope): Promise<Transaction> => {
  let current = await repository.findEntry(db, userId, id);
  if (current?.series != null) {
    await repository.lockSeries(db, current.series.id);
    current = await repository.findEntry(db, userId, id);
  }
  if (current === undefined) throw AppError.notFound();
  const reach = reachOf(scope, current);
  if (await repository.movesArchivedCofrinho(db, userId, id, reach?.seriesId ?? null, reach?.from ?? current.date)) {
    throw AppError.rule(
      "archived-cofrinho",
      "This cofrinho was deleted; its deposits and resgates can no longer change.",
    );
  }
  return current;
};

/** The one unique index on entries holds a bill to one payment a month. */
export const paidOnce = (error: unknown): never => {
  const appError = toAppError(error);
  if (appError.problem.status === 409) {
    throw AppError.conflict("bill-already-paid", "This bill is already paid this month.");
  }
  throw appError;
};

const savedEntry = async (db: Executor, userId: string, id: string): Promise<Transaction> => {
  const saved = await repository.findEntry(db, userId, id);
  if (saved === undefined) throw AppError.notFound();
  return saved;
};

/** R2, R9, D36: with `repeat_months`, `installments` or `open_ended`, the series in one database transaction. */
export const createTransaction = (db: Database, userId: string, body: CreateTransaction): Promise<Transaction> => {
  const input = check(body);
  return db.transaction(async (transaction) => {
    const category = await sharedCategory(transaction, userId, input.category_id, true);
    checkKind(input.kind, category);
    checkPlainCategory(category);
    if (input.card_id != null) await checkCard(transaction, userId, input.card_id);
    await checkOpening(transaction, userId, input.date);
    const skip = (input.first_installment ?? 1) - 1;
    const count = input.repeat_months ?? (input.installments == null ? null : input.installments - skip);
    const every = input.repeat_every ?? "month";
    let copies: string[] = [];
    if (count != null) copies = repeatDates(input.date, count, every);
    else if (input.open_ended === true) {
      copies = openDates(every, [input.date], openUntil(todaySaoPaulo(), monthEnd(input.date)));
    }
    const dates = [input.date, ...copies];
    await checkRoom(transaction, userId, dates.length);
    await checkFaturaOpen(transaction, userId, input.card_id, dates);
    const amounts =
      input.installments == null
        ? dates.map(() => input.amount)
        : installmentAmounts(input.amount, input.installments)
            .slice(skip)
            .map((amount) => amount.toFixed(2));
    const first = { ...input, amount: amounts[0] ?? input.amount };
    const seriesId = count != null || input.open_ended === true ? randomUUID() : null;
    const id = await repository.insertEntry(transaction, userId, first, seriesId, seriesId === null ? null : every);
    if (seriesId !== null) {
      await repository.insertCopies(transaction, userId, first, seriesId, every, copies, amounts.slice(1));
    }
    return savedEntry(transaction, userId, id);
  });
};

/** L1–L4 (D19): the series ends after `months` entries; growth copies the edited member `next`. The caller holds the series lock. */
const resize = async (
  db: Executor,
  userId: string,
  id: string,
  seriesId: string,
  months: number,
  next: CreateTransaction,
): Promise<void> => {
  const edited = (await repository.findEntry(db, userId, id))?.series;
  if (edited == null) throw AppError.notFound();
  const length = checkSeriesLength(months, edited.position);
  if (length < edited.total) {
    await repository.deleteBeyond(db, userId, seriesId, length);
    return;
  }
  if (length === edited.total) return;
  if (next.card_id != null) await checkCard(db, userId, next.card_id);
  const end = await repository.seriesEnd(db, userId, seriesId);
  if (end.length === 0) throw AppError.notFound();
  const added = growthDates(edited.every, end, length - edited.total);
  await checkRoom(db, userId, added.length);
  await checkFaturaOpen(db, userId, next.card_id, added);
  const amounts = added.map(() => next.amount);
  await repository.insertCopies(db, userId, next, seriesId, edited.every, added, amounts);
};

/**
 * R6, M1 (D20, D33): `following` also rewrites the series' later members and moves their day, `all` every member;
 * `repeat_months` starts a series or resizes it (D19); `open_ended` opens or stops one (D36). Absent fields stay;
 * `null` clears `note` and `card_id`.
 */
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
    const every = current.series?.every ?? "month";
    if (patch.repeat_months != null || patch.open_ended != null) checkRepeatable(current);
    if (patch.repeat_months != null && current.series?.open_ended === true) {
      throw AppError.invalid("repeat_months", "an open series has no length; stop it instead");
    }
    if (current.recurring_bill_id !== null && patch.kind != null && patch.kind !== current.kind) {
      throw AppError.invalid("kind", "a conta fixa payment stays a Saída");
    }
    if (current.cofrinho_id !== null && patch.kind != null && patch.kind !== current.kind) {
      throw AppError.invalid("kind", "a resgate stays an Entrada");
    }
    if (current.cofrinho_id !== null && patch.category_id != null && patch.category_id !== current.category.id) {
      throw AppError.invalid("category_id", "a resgate stays in Resgate");
    }
    const reach = reachOf(scope, current);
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
    if (current.cofrinho_id === null && category.id !== current.category.id) checkPlainCategory(category);
    const cardId = next.card_id ?? null;
    // D28: a kind change also rewrites the card on every reached member.
    const writesCard = cardId !== current.card_id || next.kind !== current.kind;
    // An entry keeps a since-archived card; a new card, or one written on later members, must be live.
    if (cardId !== null && writesCard && (reach !== null || cardId !== current.card_id)) {
      await checkCard(transaction, userId, cardId);
    }
    const moves = reach !== null && next.date !== current.date;
    if (moves) checkMove(every, current.date, next.date);
    const opening = await checkOpening(transaction, userId, next.date);
    if (current.cofrinho_id !== null) checkResgateDate(next.date, today);
    let members: repository.Member[] = [{ id, date: current.date, card_id: current.card_id }];
    if (reach !== null) {
      const from = moves ? fetchFrom(scope, every, current.date) : reach.from;
      members = await repository.membersFrom(transaction, userId, reach.seriesId, from);
    }
    const dates = moves
      ? moved(
          every,
          members.map((member) => member.date),
          next.date,
        )
      : members.map((member) => (member.id === id ? next.date : member.date));
    const [firstDate] = dates;
    if (moves && firstDate !== undefined) await checkOpening(transaction, userId, firstDate);
    // D30b: each member whose amount, date or card changes, against its own card and the one it ends on.
    const amountChanges = !new Money(next.amount).eq(current.amount);
    const endsOn = (memberCard: string | null) => (writesCard ? cardId : memberCard);
    const spends = members.flatMap((member, index): [string | null, string][] => {
      const to = dates[index] ?? member.date;
      const changed = amountChanges || endsOn(member.card_id) !== member.card_id || to !== member.date;
      return changed
        ? [
            [member.card_id, member.date],
            [endsOn(member.card_id), to],
          ]
        : [];
    });
    await checkFaturasOpen(transaction, userId, spends);
    const before = await lowestDays(transaction, userId, opening, today);
    const updated = await repository.updateEntry(transaction, userId, id, next).catch(paidOnce);
    if (!updated) throw AppError.notFound();
    if (reach !== null) {
      const amount = amountChanges ? next.amount : null;
      await repository.updateFollowing(transaction, userId, reach.seriesId, reach.from, next, amount, writesCard);
      if (moves) {
        const ids = members.map((member) => member.id);
        await repository.setDates(transaction, userId, ids, dates);
      }
    }
    // D28: an open series grows onto its card, which must still be live; D30b: never into a paid fatura.
    if (cardId !== null && patch.open_ended === true) {
      await checkCard(transaction, userId, cardId);
      const end =
        current.series == null ? [next.date] : await repository.seriesEnd(transaction, userId, current.series.id);
      const step = current.series?.every ?? next.repeat_every ?? "month";
      const growth = openDates(step, end, openUntil(today, monthEnd(next.date)));
      await checkFaturaOpen(transaction, userId, cardId, growth);
    }
    if (patch.open_ended === true && current.series != null && !current.series.open_ended) {
      await repository.setOpen(transaction, userId, current.series.id, true);
    } else if (patch.open_ended === true && current.series == null) {
      const step = next.repeat_every ?? "month";
      if (!(await repository.setSeries(transaction, userId, id, randomUUID(), step, true))) throw alreadyRepeated();
    } else if (patch.open_ended === false && current.series?.open_ended === true) {
      const seriesId = current.series.id;
      const after = (await repository.membersFrom(transaction, userId, seriesId, next.date))
        .filter((member) => member.date > next.date || (member.date === next.date && member.id > id))
        .map((member): [string | null, string] => [member.card_id, member.date]);
      await checkFaturasOpen(transaction, userId, after);
      await repository.deleteAfter(transaction, userId, seriesId, next.date, id);
      await repository.setOpen(transaction, userId, seriesId, false);
    }
    if (next.repeat_months != null && current.series != null) {
      await resize(transaction, userId, id, current.series.id, next.repeat_months, next);
    } else if (next.repeat_months != null) {
      if (cardId !== null) await checkCard(transaction, userId, cardId);
      const seriesId = randomUUID();
      const step = next.repeat_every ?? "month";
      if (!(await repository.setSeries(transaction, userId, id, seriesId, step, false))) throw alreadyRepeated();
      const copies = repeatDates(next.date, next.repeat_months, step);
      await checkRoom(transaction, userId, copies.length);
      await checkFaturaOpen(transaction, userId, cardId, copies);
      const amounts = copies.map(() => next.amount);
      await repository.insertCopies(transaction, userId, next, seriesId, step, copies, amounts);
    }
    await checkNeverNegative(transaction, userId, opening, today, before);
    return savedEntry(transaction, userId, id);
  });

/** `following` on a series member also deletes the members dated after it, `all` every member (D33). */
export const deleteTransaction = (db: Database, userId: string, id: string, scope: Scope): Promise<void> =>
  db.transaction(async (transaction) => {
    const current = await lockedEntry(transaction, userId, id, scope);
    const today = todaySaoPaulo();
    const { opening_date: opening } = await getSettings(transaction, userId);
    const before = await lowestDays(transaction, userId, opening, today);
    const reach = reachOf(scope, current);
    const members =
      reach === null
        ? [{ id, date: current.date, card_id: current.card_id }]
        : await repository.membersFrom(transaction, userId, reach.seriesId, reach.from);
    await checkFaturasOpen(
      transaction,
      userId,
      members.map((member): [string | null, string] => [member.card_id, member.date]),
    );
    if (reach === null) await repository.deleteEntry(transaction, userId, id);
    else {
      await repository.deleteFollowing(transaction, userId, reach.seriesId, reach.from);
      await repository.setOpen(transaction, userId, reach.seriesId, false);
    }
    await checkNeverNegative(transaction, userId, opening, today, before);
  });
