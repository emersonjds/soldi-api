import { Decimal } from "decimal.js";

import { AppError, rejectNul } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { Category, CategoryKind } from "../categories/schemas.ts";
import type { CreateTransaction, Transaction } from "./schemas.ts";

/** SOL-137: the entries one account may hold. */
export const MAX_ENTRIES = 50_000;

const yearOf = (date: string): number => Number(date.slice(0, 4));

const checkNote = (note: string): string | null => {
  rejectNul("note", note);
  const trimmed = note.trim();
  if ([...trimmed].length > 500) throw AppError.invalid("note", "must have at most 500 characters");
  return trimmed === "" ? null : trimmed;
};

/** R2: the entries in a repeat, the original included. */
export const checkRepeat = (months: number): number => {
  if (months < 2 || months > 60) throw AppError.invalid("repeat_months", "must be 2 to 60");
  return months;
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
  if (count < 2 || count > 60) throw AppError.invalid("installments", "must be 2 to 60");
  const first = input.first_installment;
  if (first != null && (first < 1 || first > count)) {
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
  if (input.repeat_months != null) checkRepeat(input.repeat_months);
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

/** Until SOL-211 ports the series writes, a request that would start, grow or spread a series stops here. */
export const seriesNotPorted = (): AppError =>
  AppError.rule("series-not-ported", "Repeated entries are not available on this server yet.");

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
