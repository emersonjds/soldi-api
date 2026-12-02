import { addMonths, firstOf, latest, monthEnd, parseMonth } from "../../shared/calendar/calendar.ts";
import type { Executor } from "../../shared/db/client.ts";
import { todaySaoPaulo } from "../../shared/today/today.ts";
import { getSettings } from "../settings/service.ts";
import {
  categoryReport,
  countedRange,
  type MonthSaving,
  parseYear,
  savingsTarget,
  savingsYear,
  yearRange,
  yearReport,
} from "./domain.ts";
import { categorySums, monthNotes, savingsByMonth } from "./repository.ts";
import type { CategoryReport, SavingsYear, YearReport } from "./schemas.ts";

export { spending } from "./domain.ts";
export { categorySums } from "./repository.ts";

/** 2 queries: the opening date and the sums of the month and the one before it, from the opening date. */
export const getCategoryReport = async (db: Executor, userId: string, monthText: string): Promise<CategoryReport> => {
  const month = parseMonth(monthText);
  const { opening_date: opening } = await getSettings(db, userId);
  const from = latest(addMonths(month, -1), opening);
  return categoryReport(month, await categorySums(db, userId, from, monthEnd(month)));
};

/** 3 queries: the settings (opening date and target), one row per month with entries and the month notes of the range. */
export const getSavingsYear = async (db: Executor, userId: string, yearText: string): Promise<SavingsYear> => {
  const year = parseYear(yearText);
  const settings = await getSettings(db, userId);
  const today = todaySaoPaulo();
  const range = yearRange(year, settings.opening_date, today);
  let sums: MonthSaving[] = [];
  let notes: { month: string; note: string }[] = [];
  if (range !== null) {
    sums = await savingsByMonth(db, userId, range.from, range.to);
    notes = await monthNotes(db, userId, firstOf(range.from), range.to);
  }
  const noteOf = new Map(notes.map(({ month, note }) => [month.slice(0, 7), note]));
  const saved = savingsYear(year, range, today, sums);
  const pct = settings.savings_target_pct;
  return {
    ...saved,
    target: range === null || pct === null ? null : savingsTarget(pct, saved.income_total, saved.saved_total),
    months: saved.months.map((month) => ({ ...month, note: noteOf.get(month.month) ?? null })),
  };
};

/** 2 queries: the opening date and the year's `categorySums`. */
export const getYearReport = async (db: Executor, userId: string, yearText: string): Promise<YearReport> => {
  const year = parseYear(yearText);
  const { opening_date: opening } = await getSettings(db, userId);
  const range = countedRange(year, opening, todaySaoPaulo());
  const sums = range === null ? [] : await categorySums(db, userId, range.from, range.to);
  return yearReport(year, range, sums);
};
