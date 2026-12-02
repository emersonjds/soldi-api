import { addMonths, firstOf, latest, monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Database } from "../../shared/db/client.ts";
import { AppError, checkNote } from "../../shared/http/problem.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { categorySums, spending } from "../reports/service.ts";
import { getSettings } from "../settings/service.ts";
import { extendOpenSeries, listEntries, openUntil } from "../transactions/service.ts";
import {
  cardFatura,
  cardsFrom,
  checkOpening,
  FATURAS_AHEAD,
  faturas,
  forecast,
  horizonEnd,
  monthView,
} from "./domain.ts";
import * as repository from "./repository.ts";
import type { CardFatura, Forecast, MonthView, UpdateMonthNote } from "./schemas.ts";

export { autoPaid, type BillMonth, billMonths, type MonthBill } from "./domain.ts";
export { billMonthRows, monthBills } from "./repository.ts";

export const getMonth = async (db: Database, userId: string, monthText: string): Promise<MonthView> => {
  const month = parseMonth(monthText);
  const today = todaySaoPaulo();
  const end = monthEnd(month);
  await extendOpenSeries(db, userId, openUntil(today, end));
  const settings = await getSettings(db, userId);
  const opening = settings.opening_date;
  checkOpening(month, opening);
  const sums = await repository.daySums(db, userId, opening, end, cardsFrom(opening));
  const bills = await repository.monthBills(db, userId);
  const payments = await repository.payments(db, userId, firstOf(opening), end);
  const overrides = await repository.billMonthRows(db, userId, firstOf(opening), end);
  const monthSums = await categorySums(db, userId, latest(month, opening), end);
  return monthView({
    month,
    settings,
    sums,
    bills,
    billMonths: overrides,
    payments,
    spending: spending(monthSums),
    today,
  });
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
  await extendOpenSeries(db, userId, openUntil(todaySaoPaulo(), last));
  const opening = (await getSettings(db, userId)).opening_date;
  checkOpening(month, opening);
  const bills = await repository.monthBills(db, userId);
  const card = bills.find((bill) => bill.id === cardId && bill.closing_day !== null);
  if (card === undefined) throw AppError.notFound();
  const sums = await repository.daySums(db, userId, opening, last, cardsFrom(opening));
  const payments = await repository.payments(db, userId, firstOf(opening), last);
  const entries = await listEntries(db, userId, addMonths(month, -2), monthEnd(month), null, cardId);
  return cardFatura(card, month, faturas(bills, sums, payments), payments, entries);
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
