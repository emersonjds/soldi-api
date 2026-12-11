import { AppError } from "../http/problem.ts";

export const yearOf = (date: string): number => Number(date.slice(0, 4));

export const monthOf = (date: string): number => Number(date.slice(5, 7)) - 1;

export const utcDay = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** From 2000 to 2100. */
export const parseMonth = (text: string, field = "month"): string => {
  const shaped = /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
  const year = yearOf(text);
  if (!shaped || year < 2000 || year > 2100) {
    throw AppError.invalid(field, "must be a month as YYYY-MM from 2000 to 2100");
  }
  return `${text}-01`;
};

export const firstOf = (date: string): string => `${date.slice(0, 7)}-01`;

export const monthEnd = (first: string): string => utcDay(yearOf(first), monthOf(first) + 1, 0);

export const addMonths = (first: string, months: number): string => utcDay(yearOf(first), monthOf(first) + months, 1);

/** Two of them subtract to their distance. */
export const monthIndex = (date: string): number => yearOf(date) * 12 + monthOf(date);

/** `dueDay` clamped to the month. */
export const dueDate = (month: string, dueDay: number): string => {
  const last = monthEnd(month);
  const day = Math.min(Math.max(dueDay, 1), Number(last.slice(8, 10)));
  return utcDay(yearOf(month), monthOf(month), day);
};

/** D28: a spend on or after the clamped closing day joins next month's fatura, due that month when `dueDay` is after `closingDay`, else the next. */
export const faturaDue = (on: string, closingDay: number, dueDay: number): string => {
  const month = firstOf(on);
  const closes = on < dueDate(month, closingDay) ? month : addMonths(month, 1);
  return dueDate(dueDay > closingDay ? closes : addMonths(closes, 1), dueDay);
};
/** D35: the parcela `month` holds when parcela `installments` falls in `lastMonth`. */
export const installmentOf = (month: string, lastMonth: string, installments: number): number | null => {
  const parcela = installments - (monthIndex(lastMonth) - monthIndex(month));
  return parcela >= 1 && parcela <= installments ? parcela : null;
};

export type BillRun = { last_month: string | null; installments: number | null };

/** D35: up to `last_month`, from parcela 1. */
export const runsIn = (bill: BillRun, month: string): boolean => {
  if (bill.last_month === null) return true;
  if (bill.installments === null) return month <= bill.last_month;
  return installmentOf(month, bill.last_month, bill.installments) !== null;
};
export const earliest = (first: string, second: string): string => (first < second ? first : second);
export const latest = (first: string, second: string): string => (first > second ? first : second);

/** D16 */
export const horizonEnd = (today: string): string => monthEnd(addMonths(firstOf(today), 11));
