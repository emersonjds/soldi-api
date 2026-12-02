import { Decimal } from "decimal.js";

import { AppError, rejectNul } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { Category, CategoryKind } from "../categories/schemas.ts";
import type { CreateTransaction, RepeatEvery, Transaction } from "./schemas.ts";

/** SOL-137: the entries one account may hold. */
export const MAX_ENTRIES = 50_000;

const yearOf = (date: string): number => Number(date.slice(0, 4));

const checkNote = (note: string): string | null => {
  rejectNul("note", note);
  const trimmed = note.trim();
  if ([...trimmed].length > 500) throw AppError.invalid("note", "must have at most 500 characters");
  return trimmed === "" ? null : trimmed;
};

/** R9 (D16 rule 3): `total` in `count` parcelas, each truncated to cents; the last takes the rest. */
export const installmentAmounts = (total: string, count: number): Decimal[] => {
  const rest = Math.max(count - 1, 0);
  const each = new Money(total).dividedBy(count).toDecimalPlaces(2, Decimal.ROUND_DOWN);
  return [...Array<Decimal>(rest).fill(each), new Money(total).minus(each.times(rest))];
};

const checkInstallments = (input: CreateTransaction, amount: string): void => {
  const count = input.installments;
  if (count == null) {
    if (input.first_installment != null) throw AppError.invalid("first_installment", "needs installments");
    return;
  }
  if (input.repeat_months != null) {
    throw AppError.invalid("installments", "cannot be combined with repeat_months");
  }
  const first = input.first_installment;
  if (first != null && first > count) {
    throw AppError.invalid("first_installment", "must be 1 to installments");
  }
  if (installmentAmounts(amount, count)[0]?.lte(0) === true) {
    throw AppError.invalid("installments", "must leave every installment above zero");
  }
};

/** D36: a Fixo with no end is an Entrada or a Diário, a card's included; a Saída with no end is a conta fixa. */
const checkOpenEnded = (input: CreateTransaction): void => {
  if (input.open_ended !== true) return;
  if (input.repeat_months != null || input.installments != null) {
    throw AppError.invalid("open_ended", "cannot be combined with repeat_months or installments");
  }
  if (input.kind === "bill") throw AppError.invalid("open_ended", "a Saída with no end is a conta fixa");
};

/** D28: only a Diário entry goes on a card. */
const checkCard = (kind: CategoryKind, cardId: string | null | undefined): void => {
  if (cardId != null && kind !== "daily") throw AppError.invalid("card_id", "only a Diário entry goes on a card");
};

/** The entry with its note trimmed (blank means none); the amount is never rounded. */
export const check = (input: CreateTransaction): CreateTransaction => {
  if (new Money(input.amount).lte(0)) throw AppError.invalid("amount", "must be greater than zero");
  const year = yearOf(input.date);
  if (year < 2000 || year > 2100) throw AppError.invalid("date", "must be from 2000 to 2100");
  const amount = checkMoney("amount", input.amount);
  const note = input.note == null ? null : checkNote(input.note);
  checkInstallments(input, amount);
  checkOpenEnded(input);
  if (input.repeat_every != null && input.repeat_months == null) {
    if (input.installments == null && input.open_ended !== true) {
      throw AppError.invalid("repeat_every", "needs repeat_months");
    }
    if (input.installments != null && input.repeat_every !== "month") {
      throw AppError.invalid("repeat_every", "installments are monthly");
    }
  }
  checkCard(input.kind, input.card_id);
  return { ...input, amount, note };
};

/** R3, R4: bill payments and resgates do not repeat. */
export const checkRepeatable = (entry: Transaction): void => {
  if (entry.recurring_bill_id !== null) {
    throw AppError.rule("repeat-not-allowed-on-bill-payment", "A bill payment cannot repeat; the bill already recurs.");
  }
  if (entry.cofrinho_id !== null) {
    throw AppError.rule("repeat-not-allowed-on-cofrinho-withdrawal", "A resgate cannot repeat.");
  }
};

export const quotaReached = (): AppError =>
  AppError.rule("quota", "This account holds the most entries allowed (50,000).");

export const alreadyRepeated = (): AppError => AppError.rule("already-repeated", "This entry already repeats.");

export const checkKind = (kind: CategoryKind, category: Category): void => {
  if (kind !== category.kind) throw AppError.invalid("category_id", "must be a category of the entry's kind");
};

/** `months::domain::parse_month`: the first day of a `YYYY-MM` from 2000 to 2100. */
export const parseMonth = (text: string): string => {
  const shaped = /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
  const year = yearOf(text);
  if (!shaped || year < 2000 || year > 2100) {
    throw AppError.invalid("month", "must be a month as YYYY-MM from 2000 to 2100");
  }
  return `${text}-01`;
};

const utcDay = (year: number, monthIndex: number, day: number): string =>
  new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);

const monthIndexOf = (date: string): number => Number(date.slice(5, 7)) - 1;

/** The month's last day. */
export const monthEnd = (first: string): string => utcDay(yearOf(first), monthIndexOf(first) + 1, 0);

/** `bills::domain::due_date`: `dueDay` clamped to the month of `month`. */
export const dueDate = (month: string, dueDay: number): string => {
  const last = monthEnd(month);
  const day = Math.min(Math.max(dueDay, 1), Number(last.slice(8, 10)));
  return utcDay(yearOf(month), monthIndexOf(month), day);
};

const nextMonth = (first: string): string => utcDay(yearOf(first), monthIndexOf(first) + 1, 1);

export const firstOf = (date: string): string => `${date.slice(0, 7)}-01`;

/**
 * D28: the due date of the fatura a spend dated `on` joins. A spend before the month's clamped closing day closes
 * this month, on or after it the next; the fatura is due in the closing month when `dueDay` is after `closingDay`,
 * else in the month after.
 */
export const faturaDue = (on: string, closingDay: number, dueDay: number): string => {
  const month = firstOf(on);
  const closes = on < dueDate(month, closingDay) ? month : nextMonth(month);
  return dueDate(dueDay > closingDay ? closes : nextMonth(closes), dueDay);
};

/** D30b: a paid fatura is frozen. */
export const faturaPaid = (): AppError => AppError.rule("fatura-paid", "This fatura is already paid.");

/** SOL-30: the inclusive dates of a `YYYY-MM` or a `YYYY` (years 2000 to 2100), or `null` for `all`. */
export const period = (text: string): [string, string] | null => {
  if (text === "all") return null;
  const monthly = /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
  const year = yearOf(text);
  if (!(monthly || /^\d{4}$/.test(text)) || year < 2000 || year > 2100) {
    throw AppError.badRequest("period must be YYYY-MM, YYYY or all");
  }
  return monthly ? [`${text}-01`, monthEnd(`${text}-01`)] : [`${text}-01-01`, `${text}-12-31`];
};

const dayOf = (date: string): number => Number(date.slice(8, 10));

const addDays = (date: string, days: number): string => utcDay(yearOf(date), monthIndexOf(date), dayOf(date) + days);

/** The month `months` after `date`'s, on `day` clamped to it. */
const monthsAfter = (date: string, months: number, day: number): string =>
  dueDate(utcDay(yearOf(date), monthIndexOf(date) + months, 1), day);

const steps = (count: number): number[] => Array.from({ length: Math.max(count, 0) }, (_slot, index) => index + 1);

const within2100 = (dates: string[]): string[] => {
  if (dates.some((date) => yearOf(date) > 2100)) throw AppError.invalid("date", "must keep every entry up to 2100");
  return dates;
};

const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

const monthIndex = (date: string): number => yearOf(date) * 12 + monthIndexOf(date);

/** `months::domain::horizon_end`: the last day of the month eleven months after `today`'s. */
export const horizonEnd = (today: string): string => monthEnd(monthsAfter(today, 11, 1));

/** L1, L4: `count` dates in the months after `last`'s, each on `day` clamped to its month; refused past 2100. */
export const followingDates = (day: number, last: string, count: number): string[] =>
  within2100(steps(count).map((step) => monthsAfter(last, step, day)));

const weeksAfter = (date: string, count: number): string[] =>
  within2100(steps(count).map((step) => addDays(date, 7 * step)));

const daysAfter = (date: string, count: number): string[] =>
  within2100(steps(count).map((step) => addDays(date, step)));

/**
 * R1 (D32): the dates of the `count - 1` copies after `date`, by step. A yearly copy counts from the original, so
 * 29 February comes back in leap years.
 */
export const repeatDates = (date: string, count: number, every: RepeatEvery): string[] => {
  const copies = count - 1;
  if (every === "week") return weeksAfter(date, copies);
  if (every === "day") return daysAfter(date, copies);
  if (every === "year") return within2100(steps(copies).map((step) => monthsAfter(date, 12 * step, dayOf(date))));
  return followingDates(dayOf(date), date, copies);
};

/** M3 (D20): the last member's day, or the larger day of the member `before` it when the last sits clamped on its month's last day. */
export const seriesDay = (last: string, before: string | undefined): number =>
  before !== undefined && last === monthEnd(last) ? Math.max(dayOf(last), dayOf(before)) : dayOf(last);

/** M3 for a yearly series: a clamped last member takes the largest day of the earlier members in its month. */
export const yearlyDay = (last: string, earlier: string[]): number => {
  if (last !== monthEnd(last)) return dayOf(last);
  return earlier
    .filter((date) => monthIndexOf(date) === monthIndexOf(last))
    .reduce((largest, date) => Math.max(largest, dayOf(date)), dayOf(last));
};

/** L1 (D19, D32): `count` members after the series' end; `end` holds its last members, last first. */
export const growthDates = (every: RepeatEvery, end: string[], count: number): string[] => {
  const [last, ...earlier] = end;
  if (last === undefined) return [];
  if (every === "week") return weeksAfter(last, count);
  if (every === "day") return daysAfter(last, count);
  if (every === "year") {
    const day = yearlyDay(last, earlier);
    return within2100(steps(count).map((step) => monthsAfter(last, 12 * step, day)));
  }
  return followingDates(seriesDay(last, earlier[0]), last, count);
};

const earliest = (first: string, second: string): string => (first < second ? first : second);

const latest = (first: string, second: string): string => (first > second ? first : second);

/** D36: open series are written through the forecast horizon, or `viewed` when later, never past 60 months from today nor 2100. */
export const openUntil = (today: string, viewed: string): string =>
  earliest(latest(horizonEnd(today), viewed), earliest(horizonEnd(monthsAfter(today, 48, 1)), "2100-12-31"));

/** D36: the members an open series still needs after `end` (its last members, last first) to reach `until`. */
export const openDates = (every: RepeatEvery, end: string[], until: string): string[] => {
  const [last] = end;
  if (last === undefined) return [];
  const count = {
    month: monthIndex(until) - monthIndex(last),
    week: Math.trunc(daysBetween(last, until) / 7),
    day: daysBetween(last, until),
    year: yearOf(until) - yearOf(last),
  }[every];
  return growthDates(every, end, count).filter((date) => date <= until);
};

/** M1 (D32): the Monday of the ISO week, the month's first day, or the day itself when the series is daily. */
export const periodStart = (every: RepeatEvery, date: string): string => {
  if (every === "week") return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
  if (every === "day") return date;
  return firstOf(date);
};

/** M4: `following` moves the day of a series only inside the edited member's month. */
export const checkDayMove = (from: string, to: string): void => {
  if (firstOf(from) !== firstOf(to)) {
    throw AppError.invalid("date", "must stay in this entry's month when the series moves");
  }
};

/** M4 (D32): a weekly series moves inside the edited member's ISO week, a daily one never, the others inside its month. */
export const checkMove = (every: RepeatEvery, from: string, to: string): void => {
  if (every === "week" && periodStart(every, from) !== periodStart(every, to)) {
    throw AppError.invalid("date", "must stay in this entry's week when the series moves");
  }
  if (every === "day" && from !== to) {
    throw AppError.invalid("date", "must stay in this entry's day when the series moves");
  }
  if (every === "month" || every === "year") checkDayMove(from, to);
};

const sharesPeriod = (dates: string[], period: (date: string) => string): boolean => {
  const periods = dates.map(period);
  return periods.some((value, index) => value === periods[index + 1]);
};

/** M2, M5: `dates` (by `date, id`) each on `day` clamped to its own month; refused when two share a month. */
export const movedDates = (dates: string[], day: number): string[] => {
  if (sharesPeriod(dates, firstOf)) {
    throw AppError.invalid("date", "must not move a series with two entries in one month");
  }
  return dates.map((date) => dueDate(date, day));
};

/** M2, M5 (D32): `dates` on `to`'s weekday in their own ISO week, or on its day in their own month. */
export const moved = (every: RepeatEvery, dates: string[], to: string): string[] => {
  if (every !== "week") return movedDates(dates, dayOf(to));
  const monday = (date: string) => periodStart(every, date);
  if (sharesPeriod(dates, monday)) {
    throw AppError.invalid("date", "must not move a series with two entries in one week");
  }
  const offset = daysBetween(monday(to), to);
  return within2100(dates.map((date) => addDays(monday(date), offset)));
};

/** L3, L4: a series resized to `months` keeps the member at `position` and those before it. */
export const checkSeriesLength = (months: number, position: number): number => {
  if (months < 2 || months > 60) throw AppError.invalid("repeat_months", "must be 2 to 60");
  if (months < position) throw AppError.invalid("repeat_months", "must keep this entry and the ones before it");
  return months;
};

/** The entry as a draft to copy: same day, amount, kind, category, note and card. */
export const copyOf = (entry: Transaction): CreateTransaction => ({
  date: entry.date,
  amount: entry.amount,
  kind: entry.kind,
  category_id: entry.category.id,
  note: entry.note,
  card_id: entry.card_id,
});
