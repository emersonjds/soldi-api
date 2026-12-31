import { addMonths, firstOf, horizonEnd, latest, monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Database } from "../../shared/db/client.ts";
import { billMonths, cardsFrom, faturas } from "../../shared/db/faturas.ts";
import { AppError, checkNote } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { categorySums, spending } from "../reports/service.ts";
import { getSettings } from "../settings/service.ts";
import { extendOpenSeries, listEntries, openUntil } from "../transactions/service.ts";
import { cardFatura, checkOpening, FATURAS_AHEAD, forecast, monthView } from "./domain.ts";
import * as repository from "./repository.ts";
import type { CardFatura, Forecast, MonthRange, MonthView, UpdateMonthNote } from "./schemas.ts";

export { autoPaid, type MonthBill, nextDue } from "./domain.ts";
export { billMonthRows, monthBills, payments, saved } from "./repository.ts";

export const MAX_RANGE_MONTHS = 24;

const monthViews = async (db: Database, userId: string, first: string, end: string) => {
  const today = todaySaoPaulo();
  await extendOpenSeries(db, userId, openUntil(today, end));
  const settings = await getSettings(db, userId);
  const opening = settings.opening_date;
  checkOpening(first, opening);
  const sums = await repository.daySums(db, userId, opening, end, cardsFrom(opening));
  const bills = await repository.monthBills(db, userId);
  const payments = await repository.payments(db, userId, firstOf(opening), end);
  const overrides = await repository.billMonthRows(db, userId, firstOf(opening), end);
  return async (month: string): Promise<MonthView> =>
    monthView({
      month,
      settings,
      sums,
      bills,
      billMonths: overrides,
      payments,
      spending: spending(await categorySums(db, userId, latest(month, opening), monthEnd(month))),
      today,
    });
};

export const getMonth = async (db: Database, userId: string, monthText: string): Promise<MonthView> => {
  const month = parseMonth(monthText);
  const view = await monthViews(db, userId, month, monthEnd(month));
  return view(month);
};

/** SOL-253: up to 24 months and their entries in one read. */
export const getMonthRange = async (
  db: Database,
  userId: string,
  fromText: string,
  toText: string,
): Promise<MonthRange> => {
  const first = parseMonth(fromText, "from");
  const last = parseMonth(toText, "to");
  if (last < first) throw AppError.invalid("to", "must not be before from");
  if (last > addMonths(first, MAX_RANGE_MONTHS - 1)) {
    throw AppError.invalid("to", `must be at most ${MAX_RANGE_MONTHS} months from from`);
  }
  const end = monthEnd(last);
  const view = await monthViews(db, userId, first, end);
  const months: MonthView[] = [];
  for (let month = first; month <= last; month = addMonths(month, 1)) months.push(await view(month));
  return { months, transactions: await listEntries(db, userId, first, end, null, null) };
};

/** SOL-119: a card's fatura and the next six. */
export const getFatura = async (
  db: Database,
  userId: string,
  monthText: string,
  cardId: string,
): Promise<CardFatura> => {
  const month = parseMonth(monthText);
  const last = monthEnd(addMonths(month, FATURAS_AHEAD));
  const today = todaySaoPaulo();
  await extendOpenSeries(db, userId, openUntil(today, last));
  const opening = (await getSettings(db, userId)).opening_date;
  checkOpening(month, opening);
  const bills = await repository.monthBills(db, userId);
  const card = bills.find((bill) => bill.id === cardId && bill.closing_day !== null);
  if (card === undefined) throw AppError.notFound();
  const sums = await repository.daySums(db, userId, opening, last, cardsFrom(opening));
  const payments = await repository.payments(db, userId, firstOf(opening), last);
  const overrides = billMonths(await repository.billMonthRows(db, userId, firstOf(opening), last));
  const entries = await listEntries(db, userId, addMonths(month, -2), monthEnd(month), null, cardId);
  const all = faturas([card], sums, payments, overrides, opening, today);
  return cardFatura(card, month, all, payments, entries);
};

/** D16: the same reads whatever the horizon, after D36 growth. */
export const getForecast = async (db: Database, userId: string): Promise<Forecast> => {
  const today = todaySaoPaulo();
  const to = horizonEnd(today);
  await extendOpenSeries(db, userId, openUntil(today, to));
  const settings = await getSettings(db, userId);
  const opening = settings.opening_date;
  const sums = await repository.daySums(db, userId, opening, to, cardsFrom(opening));
  const bills = await repository.monthBills(db, userId);
  const payments = await repository.payments(db, userId, firstOf(opening), to);
  const overrides = await repository.billMonthRows(db, userId, firstOf(opening), to);
  return forecast({ settings, sums, bills, billMonths: overrides, payments, today });
};

/** N5: any month from 2000 to 2100; a blank note deletes the month's. */
export const setNote = async (db: Database, userId: string, monthText: string, input: UpdateMonthNote) => {
  const month = parseMonth(monthText);
  await repository.setNote(db, userId, month, checkNote(input.note));
};
