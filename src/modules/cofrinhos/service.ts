import { dueDate, firstOf, latest, monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Database, Executor } from "../../shared/db/client.ts";
import { checkNeverNegative, checkResgateDate, lowestDays } from "../../shared/db/cofrinhos.ts";
import { billMonths } from "../../shared/db/faturas.ts";
import { AppError } from "../../shared/http/problem.ts";
import { Money } from "../../shared/money/money.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import type { Category } from "../categories/schemas.ts";
import { findActive, isCofrinhoParent, savings } from "../categories/service.ts";
import { billMonthRows, nextDue, payments, saved } from "../months/service.ts";
import { getSettings, lockSettings } from "../settings/service.ts";
import type { Transaction } from "../transactions/schemas.ts";
import { checkEntry, checkOpening, checkRoom, insertEntry, movements } from "../transactions/service.ts";
import { cofrinhos, notACofrinho } from "./domain.ts";
import * as repository from "./repository.ts";
import type { Cofrinhos, Withdraw } from "./schemas.ts";

export const listCofrinhos = async (db: Database, userId: string, month: string | undefined): Promise<Cofrinhos> => {
  const today = todaySaoPaulo();
  const first = month === undefined ? firstOf(today) : parseMonth(month);
  const { opening_date: opening } = await getSettings(db, userId);
  const rows = await repository.balances(db, userId, opening, today);
  const savedThisMonth = await saved(db, userId, latest(first, opening), monthEnd(first));
  const next = await repository.nextContributions(db, userId, today);
  const overrides = billMonths(await billMonthRows(db, userId, firstOf(today), "2100-12-31"));
  const paid = await payments(db, userId, firstOf(opening), "2100-12-31");
  for (const bill of await repository.savingsBills(db, userId)) {
    const due = nextDue(bill, overrides, paid, opening, today);
    const series = next.get(bill.category_id);
    if (due === null || (series !== undefined && series.date <= due.date)) continue;
    const until = bill.last_month === null ? null : dueDate(bill.last_month, bill.due_day);
    next.set(bill.category_id, { amount: due.amount, day: bill.due_day, every: "month", date: due.date, until });
  }
  return cofrinhos(rows, savedThisMonth, next, today);
};

const findCofrinho = async (db: Executor, userId: string, id: string): Promise<Category> => {
  const category = await findActive(db, userId, id);
  if (category === undefined) throw AppError.notFound();
  const parent = category.parent_id === null ? undefined : await findActive(db, userId, category.parent_id);
  const economia = category.is_savings && category.kind === "bill";
  if (!economia && !isCofrinhoParent(parent)) throw notACofrinho();
  return category;
};

/** D58: settings lock, lowest days, resgate, entry lock and ceiling, then the check. */
export const withdraw = (db: Database, userId: string, id: string, input: Withdraw): Promise<Transaction> =>
  db.transaction(async (transaction) => {
    const today = todaySaoPaulo();
    const { opening_date: opening } = await lockSettings(transaction, userId);
    const before = await lowestDays(transaction, userId, opening, today);
    const cofrinho = await findCofrinho(transaction, userId, id);
    const resgate = await savings(transaction, userId, "income");
    const entry = checkEntry({
      date: input.date,
      amount: input.amount,
      kind: "income",
      category_id: resgate.id,
      note: input.note,
    });
    checkResgateDate(entry.date, today);
    await checkOpening(transaction, userId, entry.date);
    await checkRoom(transaction, userId, 1);
    const transactionId = await insertEntry(transaction, userId, entry, null, null, null, cofrinho.id);
    await checkNeverNegative(transaction, userId, opening, today, before);
    return {
      id: transactionId,
      date: entry.date,
      amount: new Money(entry.amount).toFixed(2),
      kind: entry.kind,
      category: resgate,
      note: entry.note ?? null,
      recurring_bill_id: null,
      cofrinho_id: cofrinho.id,
      series: null,
      card_id: null,
      bill_month: null,
    };
  });

export const listMovements = async (
  db: Database,
  userId: string,
  id: string,
  limit: number,
): Promise<Transaction[]> => {
  if (limit < 1 || limit > 200) throw AppError.invalid("limit", "must be 1 to 200");
  await findCofrinho(db, userId, id);
  return movements(db, userId, id, limit);
};
