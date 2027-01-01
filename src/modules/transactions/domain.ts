import { Decimal } from "decimal.js";

import {
  addMonths,
  dueDate,
  earliest,
  firstOf,
  horizonEnd,
  latest,
  monthEnd,
  monthIndex,
  monthOf,
  parseMonth,
  utcDay,
  yearOf,
} from "../../shared/calendar/calendar.ts";
import { AppError, rejectNul, trim } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { Category, CategoryKind } from "../categories/schemas.ts";
import type { CreateTransaction, RepeatEvery, Transaction } from "./schemas.ts";

const checkNote = (note: string): string | null => {
  rejectNul("note", note);
  const trimmed = trim(note);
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

/** A blank note means none; the amount is never rounded. */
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

/** SOL-290, SOL-295: the paid month after an edit, as its first day; null on an entry that pays no bill. */
export const editedMonth = (current: Transaction, asked: string | null | undefined): string | null => {
  if (current.bill_month === null) {
    if (asked != null) throw AppError.invalid("bill_month", "only a conta fixa payment has a month");
    return null;
  }
  return asked == null ? firstOf(current.bill_month) : parseMonth(asked, "bill_month");
};

export const quotaReached = (): AppError =>
  AppError.rule("quota", "This account holds the most entries allowed (50,000).");

export const alreadyRepeated = (): AppError => AppError.rule("already-repeated", "This entry already repeats.");

export const cannotBecomeBill = (): AppError =>
  AppError.rule("cannot-become-bill", "Only a standalone Saída entry can become a recurring bill.");

/** R8 */
export const checkConvertible = (entry: Transaction): void => {
  const standalone = entry.recurring_bill_id === null && entry.cofrinho_id === null && entry.series === null;
  if (entry.kind !== "bill" || !standalone) throw cannotBecomeBill();
};

/** D44: a member of a monthly `bill` series off any card brings its series into a conta fixa. */
export const checkSeriesConvertible = (entry: Transaction): void => {
  const monthly = entry.series?.every === "month";
  const loose = entry.recurring_bill_id === null && entry.cofrinho_id === null && entry.card_id === null;
  if (entry.kind !== "bill" || !loose || !monthly) throw cannotBecomeBill();
};

export const seriesSharedMonth = (): AppError =>
  AppError.rule("series-shared-month", "Two entries of this series fall in one month; delete one first.");

export const checkKind = (kind: CategoryKind, category: Category): void => {
  if (kind !== category.kind) throw AppError.invalid("category_id", "must be a category of the entry's kind");
};

/** SOL-194: `Resgate` takes only the resgates the Cofrinhos screen writes. */
export const checkPlainCategory = (category: Category): void => {
  if (category.kind === "income" && category.is_savings) {
    throw AppError.invalid("category_id", "Resgate takes only a cofrinho's resgates");
  }
};

/** SOL-30: the inclusive dates of a `YYYY-MM` or a `YYYY` (years 2000 to 2100), or `null` for `all`. */
export type Period = { from: string; to: string };

export const period = (text: string): Period | null => {
  if (text === "all") return null;
  const monthly = /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
  const year = yearOf(text);
  if (!(monthly || /^\d{4}$/.test(text)) || year < 2000 || year > 2100) {
    throw AppError.badRequest("period must be YYYY-MM, YYYY or all");
  }
  return monthly ? { from: `${text}-01`, to: monthEnd(`${text}-01`) } : { from: `${text}-01-01`, to: `${text}-12-31` };
};

const dayOf = (date: string): number => Number(date.slice(8, 10));

const addDays = (date: string, days: number): string => utcDay(yearOf(date), monthOf(date), dayOf(date) + days);

const monthsAfter = (date: string, months: number, day: number): string => dueDate(addMonths(date, months), day);

const steps = (count: number): number[] => Array.from({ length: Math.max(count, 0) }, (_slot, index) => index + 1);

const within2100 = (dates: string[]): string[] => {
  if (dates.some((date) => yearOf(date) > 2100)) throw AppError.invalid("date", "must keep every entry up to 2100");
  return dates;
};

const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** L1, L4: refused past 2100. */
export const followingDates = (day: number, last: string, count: number): string[] =>
  within2100(steps(count).map((step) => monthsAfter(last, step, day)));

const weeksAfter = (date: string, count: number): string[] =>
  within2100(steps(count).map((step) => addDays(date, 7 * step)));

const daysAfter = (date: string, count: number): string[] =>
  within2100(steps(count).map((step) => addDays(date, step)));

/** R1 (D32): a yearly copy counts from the original, so 29 February comes back in leap years. */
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
    .filter((date) => monthOf(date) === monthOf(last))
    .reduce((largest, date) => Math.max(largest, dayOf(date)), dayOf(last));
};

/** L1 (D19, D32): `end` holds the last members, last first. */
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

/** D36: open series are written through the forecast horizon, or `viewed` when later, never past 60 months from today nor 2100. */
export const openUntil = (today: string, viewed: string): string =>
  earliest(latest(horizonEnd(today), viewed), earliest(horizonEnd(monthsAfter(today, 48, 1)), "2100-12-31"));

/** D36: the members an open series still needs after `end` (its last members, last first) to reach `until`; SOL-299: none in the periods up to `grown`. */
export const openDates = (every: RepeatEvery, end: string[], until: string, grown: string | null = null): string[] => {
  const [last] = end;
  if (last === undefined) return [];
  const count = {
    month: monthIndex(until) - monthIndex(last),
    week: Math.trunc(daysBetween(last, until) / 7),
    day: daysBetween(last, until),
    year: yearOf(until) - yearOf(last),
  }[every];
  return growthDates(every, end, count).filter(
    (date) => date <= until && (grown === null || periodStart(every, date) > periodStart(every, grown)),
  );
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

/** M2, M5: refused when two share a month. */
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

export const copyOf = (entry: Transaction): CreateTransaction => ({
  date: entry.date,
  amount: entry.amount,
  kind: entry.kind,
  category_id: entry.category.id,
  note: entry.note,
  card_id: entry.card_id,
});
