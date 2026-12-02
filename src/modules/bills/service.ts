import { firstOf, monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import { faturaPaid, paidIn } from "../../shared/db/cards.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { checkNeverNegative, lowestDays } from "../../shared/db/cofrinhos.ts";
import { lockEntries } from "../../shared/db/locks.ts";
import { AppError } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { cardGroup } from "../categories/service.ts";
import { autoPaid, billMonthRows, billMonths, monthBills } from "../months/service.ts";
import { getSettings } from "../settings/service.ts";
import type { Transaction } from "../transactions/schemas.ts";
import {
  cannotBecomeBill,
  checkConvertible,
  checkEntry,
  checkOpening,
  checkRoom,
  checkSeriesConvertible,
  countPeriod,
  deletePayment,
  findEntry,
  insertAutoPayments,
  insertEntry,
  linkBill,
  linkSeries,
  lockSeries,
  MAX_ENTRIES,
  paidOnce,
  seriesBlockers,
  seriesSharedMonth,
} from "../transactions/service.ts";
import { billEnded, check, checkMonth, checkOccurrence, checkPlan, planPatch, stopMonth } from "./domain.ts";
import * as repository from "./repository.ts";
import type { Bill, CreateBill, PayBill, SetBillMonth, UpdateBill } from "./schemas.ts";

const notOneOfYourBillCategories = (field: string): AppError =>
  AppError.invalid(field, "must be one of your bill categories");

export const listBills = (db: Executor, userId: string, includeInactive: boolean): Promise<Bill[]> =>
  repository.listBills(db, userId, includeInactive, firstOf(todaySaoPaulo()));

/** Rule 11: one of the caller's active `bill` categories. */
const checkCategory = async (db: Executor, userId: string, id: string): Promise<void> => {
  if ((await repository.billCategoryIds(db, userId, [id])).length === 0)
    throw notOneOfYourBillCategories("category_id");
};

/** A bill pays and resumes only on a `bill` category; an archived one still counts. */
const checkBillKind = async (db: Executor, userId: string, categoryId: string): Promise<void> => {
  if (!(await repository.isBillCategory(db, userId, categoryId))) throw notOneOfYourBillCategories("category_id");
};

/** D28: a card never pays into `Economia` or a cofrinho. */
const checkCardCategory = async (db: Executor, userId: string, categoryId: string): Promise<void> => {
  if (await repository.isSavingsCategory(db, userId, categoryId)) {
    throw AppError.invalid("category_id", "a card never pays into Economia or a cofrinho");
  }
};

const found = <Row>(row: Row | undefined): Row => {
  if (row === undefined) throw AppError.notFound();
  return row;
};

/** D44: the member's series, locked and re-read, with the last day its members stay as payments. */
const convertibleSeries = async (
  db: Executor,
  userId: string,
  entry: Transaction,
  seriesId: string,
): Promise<{ seriesId: string; through: string }> => {
  checkSeriesConvertible(entry);
  await lockSeries(db, seriesId);
  // Re-read under the lock: a concurrent conversion may have taken the series.
  if ((await findEntry(db, userId, entry.id))?.series?.id !== seriesId) throw cannotBecomeBill();
  const through = monthEnd(firstOf(todaySaoPaulo()));
  const blockers = await seriesBlockers(db, userId, seriesId, through);
  if (blockers.mixed) throw cannotBecomeBill();
  if (blockers.shared_month) throw seriesSharedMonth();
  return { seriesId, through };
};

/** R8 (SOL-21), D44: with `transactionId`, that entry becomes the new bill's payment; a monthly series member brings its series. */
export const createBill = (
  db: Database,
  userId: string,
  body: CreateBill,
  transactionId: string | undefined,
): Promise<Bill> => {
  const input = check(body, "");
  if (input.installments != null && input.last_month != null) {
    checkPlan(input.installments, input.last_month, firstOf(todaySaoPaulo()));
  }
  if (transactionId !== undefined && input.closing_day != null) {
    throw AppError.invalid("transaction_id", "an entry becomes a conta fixa, never a card");
  }
  return db.transaction(async (transaction) => {
    let series: { seriesId: string; through: string } | null = null;
    if (transactionId !== undefined) {
      const entry = found(await findEntry(transaction, userId, transactionId));
      if (entry.series === null) checkConvertible(entry);
      else series = await convertibleSeries(transaction, userId, entry, entry.series.id);
    }
    let categoryId = input.category_id;
    if (categoryId == null) {
      categoryId = await cardGroup(transaction, userId);
      await checkCardCategory(transaction, userId, categoryId);
    } else {
      await checkCategory(transaction, userId, categoryId);
      if (input.closing_day != null) await checkCardCategory(transaction, userId, categoryId);
    }
    const bill = await repository.insertBill(transaction, userId, { ...input, category_id: categoryId });
    if (series !== null) {
      await linkSeries(transaction, userId, series.seriesId, bill.id, series.through);
    } else if (transactionId !== undefined) {
      const today = todaySaoPaulo();
      const { opening_date: opening } = await getSettings(transaction, userId);
      const before = await lowestDays(transaction, userId, opening, today);
      if (!(await linkBill(transaction, userId, transactionId, bill.id, bill.category_id))) throw cannotBecomeBill();
      await checkNeverNegative(transaction, userId, opening, today, before);
    }
    return bill;
  });
};

/** Checks and inserts the onboarding bills; errors name `bills[i].<field>`. */
export const insertAll = async (db: Executor, userId: string, bills: CreateBill[]): Promise<void> => {
  const checked = bills.map((bill, index) => check(bill, `bills[${index}].`));
  // D28: a card is created from Contas fixas only.
  const card = checked.findIndex((bill) => bill.closing_day != null);
  if (card !== -1) throw AppError.invalid(`bills[${card}].closing_day`, "a card is added from Contas fixas");
  // D35: `check` already refuses `last_month` without `installments`.
  const parcelado = checked.findIndex((bill) => bill.installments != null);
  if (parcelado !== -1) {
    throw AppError.invalid(`bills[${parcelado}].installments`, "a parcelado conta fixa is added from Contas fixas");
  }
  // Cards are refused above and `check` requires a conta fixa's category.
  const ids = checked.map((bill) => {
    if (bill.category_id == null) throw new Error("a conta fixa always has a category");
    return bill.category_id;
  });
  const allowed = await repository.billCategoryIds(db, userId, ids);
  const refused = ids.findIndex((id) => !allowed.includes(id));
  if (refused !== -1) throw notOneOfYourBillCategories(`bills[${refused}].category_id`);
  await repository.insertAll(db, userId, checked);
};

export const updateBill = (db: Database, userId: string, id: string, patch: UpdateBill): Promise<Bill> =>
  db.transaction(async (transaction) => {
    const current = found(await repository.findBill(transaction, userId, id));
    // D58: settings before entries, as `payBill`; the paid months below then include any payment in flight.
    await getSettings(transaction, userId);
    await lockEntries(transaction, userId);
    // D28: a conta fixa never turns into a card, so its past payments keep their meaning.
    if (current.closing_day === null && patch.closing_day != null) {
      throw AppError.invalid("closing_day", "only a card has a closing day");
    }
    if (current.closing_day !== null && patch.active === false) {
      throw AppError.invalid("active", "a card has no pause; delete it instead");
    }
    const plan = planPatch(patch.installments, patch.last_month);
    if (plan.kind === "drop" && current.installments === null) {
      throw AppError.invalid("installments", "only a parcelado bill drops its parcelas");
    }
    const set = plan.kind === "set" ? plan.lastMonth : null;
    let installments = plan.kind === "set" ? plan.installments : null;
    if (plan.kind === "keep") installments = current.installments;
    const categoryId = patch.category_id ?? current.category_id;
    const next = check(
      {
        name: patch.name ?? current.name,
        amount: patch.amount ?? current.amount,
        due_day: patch.due_day ?? current.due_day,
        category_id: categoryId,
        closing_day: patch.closing_day ?? current.closing_day,
        installments,
        last_month: set ?? (installments === null ? null : current.last_month),
        variable: patch.variable ?? current.variable,
      },
      "",
    );
    // A bill keeps an archived category until the user picks another one.
    if (patch.category_id != null && patch.category_id !== current.category_id) {
      await checkCategory(transaction, userId, patch.category_id);
      if (next.closing_day != null) await checkCardCategory(transaction, userId, patch.category_id);
    }
    const today = todaySaoPaulo();
    const thisMonth = firstOf(today);
    if (
      current.closing_day !== null &&
      next.closing_day !== current.closing_day &&
      (await repository.paidSince(transaction, userId, id, thisMonth))
    ) {
      throw faturaPaid();
    }
    if (plan.kind === "set") {
      checkPlan(plan.installments, plan.lastMonth, thisMonth);
      const paid = await repository.lastPaid(transaction, userId, id);
      if (paid !== null && plan.lastMonth < firstOf(paid)) {
        throw AppError.invalid("last_month", "must keep the paid months");
      }
    }
    if ((current.installments !== null || plan.kind !== "keep") && patch.active != null) {
      throw AppError.invalid("active", "a parcelado bill ends on its last parcela");
    }
    // D35: Parar keeps this month and any month paid ahead; Retomar after the end restarts D17, and so does a plan on a
    // stopped Fixo or a dropped plan (D46).
    const ended = current.last_month !== null && current.last_month < thisMonth;
    let lastMonth = set ?? current.last_month;
    let restart = false;
    if (patch.active === false && current.active) {
      lastMonth = stopMonth(today, await repository.lastPaid(transaction, userId, id));
    } else if (patch.active === true && !current.active) {
      await checkBillKind(transaction, userId, categoryId);
      [lastMonth, restart] = [null, ended];
    } else if (patch.active == null && set !== null && !current.active) {
      await checkBillKind(transaction, userId, categoryId);
      [lastMonth, restart] = [set, ended];
    } else if (patch.active == null && plan.kind === "drop") {
      if (ended) await checkBillKind(transaction, userId, categoryId);
      [lastMonth, restart] = [null, ended];
    }
    return found(await repository.updateBill(transaction, userId, id, next, lastMonth, restart));
  });

export const archiveBill = async (db: Executor, userId: string, id: string): Promise<void> => {
  if (!(await repository.archiveBill(db, userId, id))) throw AppError.notFound();
};

/**
 * Rules 2 to 4 and 12: one bill entry a month, inside `month` when given; D35: none after `last_month`. D28: a card's
 * fatura needs its amount and stays payable once the card is archived.
 */
export const payBill = (
  db: Database,
  userId: string,
  id: string,
  monthText: string | undefined,
  input: PayBill,
): Promise<Transaction> => {
  const month = monthText === undefined ? null : parseMonth(monthText);
  return db.transaction(async (transaction) => {
    const { category_id: categoryId } = found(await repository.findPayable(transaction, userId, id));
    await checkBillKind(transaction, userId, categoryId);
    const paidMonth = month ?? firstOf(input.date);
    // D58: settings before entries.
    await getSettings(transaction, userId);
    // D56: a PUT on this month commits before the amount is read, or waits for this payment.
    await lockEntries(transaction, userId);
    // D35: re-read under the locks; a Parar that committed first moved `last_month`.
    const bill = found(await repository.findPayable(transaction, userId, id));
    const amount =
      input.amount ?? (await repository.monthAmount(transaction, userId, bill.id, paidMonth)) ?? bill.amount;
    if (amount === null) throw AppError.invalid("amount", "required for a card");
    const entry = checkEntry({
      date: input.date,
      amount,
      kind: "bill",
      category_id: bill.category_id,
      note: null,
      open_ended: false,
      card_id: null,
    });
    if (month !== null && (entry.date < month || entry.date > monthEnd(month))) {
      throw AppError.invalid("date", "must be in the month");
    }
    if (bill.last_month !== null && paidMonth > bill.last_month) throw billEnded();
    await checkOpening(transaction, userId, entry.date);
    await checkRoom(transaction, userId, 1);
    const paidId = await insertEntry(transaction, userId, entry, null, null, bill.id).catch(paidOnce);
    return found(await findEntry(transaction, userId, paidId));
  });
};

/**
 * D55: pays each fixed-amount conta fixa due in `(auto_paid_through, today]` on its due date, then moves every bill of
 * the user to `today`. D42: stops silently at the ceiling, as D36.
 */
export const autoPay = async (db: Executor, userId: string, today: string): Promise<void> => {
  if (!(await repository.anyBehind(db, userId, today))) return;
  await db.transaction(async (transaction) => {
    // D58: settings before entries.
    const { opening_date: opening } = await getSettings(transaction, userId);
    await lockEntries(transaction, userId);
    // Re-read under the lock: a concurrent request may have caught up already.
    const read = await repository.behind(transaction, userId, today);
    if (read.length === 0) return;
    const after = new Map(read);
    const overrides = billMonths(await billMonthRows(transaction, userId, firstOf(opening), today));
    const due = (await monthBills(transaction, userId)).flatMap((bill): [string, string][] => {
      const watermark = after.get(bill.id);
      if (watermark === undefined) return [];
      return autoPaid(bill, overrides, watermark, opening, today).map((date) => [date, bill.id]);
    });
    if (due.length > 0) {
      due.sort(([leftDate, leftId], [rightDate, rightId]) =>
        leftDate === rightDate ? (leftId < rightId ? -1 : 1) : leftDate.localeCompare(rightDate),
      );
      const held = await countPeriod(transaction, userId, null);
      const room = due.slice(0, Math.max(MAX_ENTRIES - held, 0));
      await insertAutoPayments(
        transaction,
        userId,
        room.map(([, billId]) => billId),
        room.map(([date]) => date),
      );
    }
    await repository.paidThrough(transaction, userId, read, today);
  });
};

/** Rule 5: deletes the bill's entry of `month`. */
export const unpayBill = async (db: Database, userId: string, id: string, monthText: string): Promise<void> => {
  const first = parseMonth(monthText);
  await db.transaction(async (transaction) => {
    // D58: the payment may have been a deposit a later resgate spent.
    const today = todaySaoPaulo();
    const { opening_date: opening } = await getSettings(transaction, userId);
    const before = await lowestDays(transaction, userId, opening, today);
    if (!(await deletePayment(transaction, userId, id, first, monthEnd(first)))) throw AppError.notFound();
    await checkNeverNegative(transaction, userId, opening, today, before);
  });
};

/** D56: `month`'s own amount or skip; never a card, outside the run or on a paid month. */
export const setBillMonth = async (
  db: Database,
  userId: string,
  id: string,
  monthText: string,
  body: SetBillMonth,
): Promise<void> => {
  const month = parseMonth(monthText);
  const input = checkMonth(body);
  await db.transaction(async (transaction) => {
    // D55's order is settings → entries → bill rows; a catch-up or a Pagar sees this month before or after.
    await lockEntries(transaction, userId);
    // `monthBills` keeps archived cards; an archived bill is not found (R4).
    found(await repository.findBill(transaction, userId, id));
    const bill = found((await monthBills(transaction, userId)).find((owing) => owing.id === id));
    checkOccurrence(bill, month);
    if (await paidIn(transaction, userId, id, [month])) {
      throw AppError.conflict("bill-already-paid", "This bill is already paid this month.");
    }
    await repository.setMonth(transaction, userId, id, month, input);
  });
};

/** D56: `month` follows the bill again; nothing to remove is fine. */
export const restoreBillMonth = async (db: Database, userId: string, id: string, monthText: string): Promise<void> => {
  const month = parseMonth(monthText);
  await db.transaction(async (transaction) => {
    await lockEntries(transaction, userId);
    found(await repository.findBill(transaction, userId, id));
    await repository.deleteMonth(transaction, userId, id, month);
  });
};
