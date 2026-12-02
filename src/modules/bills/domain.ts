import { addMonths, type BillRun, firstOf, runsIn } from "../../shared/calendar/calendar.ts";
import { AppError, rejectNul } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { CreateBill, SetBillMonth } from "./schemas.ts";

/** Rust's `str::trim`: Unicode White_Space at both ends. */
const trim = (text: string): string => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

const inRange = (value: number, low: number, high: number): boolean => value >= low && value <= high;

/** The bill with its name trimmed; error fields start with `prefix` (`"bills[2]."`). D28: a conta fixa has an amount and no closing day, a card the reverse. */
export const check = <Body extends CreateBill>(
  bill: Body,
  prefix: string,
): Body & { name: string; amount: string | null } => {
  const field = (name: string) => `${prefix}${name}`;
  rejectNul(field("name"), bill.name);
  const name = trim(bill.name);
  if (name === "" || [...name].length > 100) throw AppError.invalid(field("name"), "must have 1 to 100 characters");
  const closingDay = bill.closing_day ?? null;
  let amount: string | null = null;
  if (closingDay === null) {
    if (bill.amount == null) throw AppError.invalid(field("amount"), "is required");
    if (new Money(bill.amount).lte(0)) throw AppError.invalid(field("amount"), "must be greater than zero");
    amount = checkMoney(field("amount"), bill.amount);
  } else {
    if (bill.amount != null) throw AppError.invalid(field("amount"), "a card has no amount");
    if (!inRange(closingDay, 1, 31)) throw AppError.invalid(field("closing_day"), "must be 1 to 31");
  }
  if (bill.variable === true && closingDay !== null) {
    throw AppError.invalid(field("variable"), "a card's fatura already varies");
  }
  if (closingDay === null && bill.category_id == null) throw AppError.invalid(field("category_id"), "is required");
  if (!inRange(bill.due_day, 1, 31)) throw AppError.invalid(field("due_day"), "must be 1 to 31");
  const installments = bill.installments ?? null;
  const lastMonth = bill.last_month ?? null;
  if (installments !== null || lastMonth !== null) {
    if (closingDay !== null) throw AppError.invalid(field("installments"), "a card has no parcelas");
    if (installments !== null && !inRange(installments, 2, 60)) {
      throw AppError.invalid(field("installments"), "must be 2 to 60");
    }
    if (lastMonth === null) throw AppError.invalid(field("last_month"), "is required with installments");
    if (installments === null) throw AppError.invalid(field("installments"), "is required with last_month");
  }
  return { ...bill, name, amount };
};

/** D35: a parcelado bill ends on a month's first day, from `thisMonth` to `installments` months ahead. */
export const checkPlan = (installments: number, lastMonth: string, thisMonth: string): void => {
  const latest = addMonths(thisMonth, installments);
  if (lastMonth !== firstOf(lastMonth) || lastMonth < thisMonth || lastMonth > latest) {
    throw AppError.invalid("last_month", "must be a month from now to the last parcela");
  }
};

/** What a patch does to a bill's parcelas (D46). */
export type PlanPatch = { kind: "keep" } | { kind: "drop" } | { kind: "set"; installments: number; lastMonth: string };

/** D46: both absent keep the plan, both `null` drop it, both values set it. */
export const planPatch = (installments: number | null | undefined, lastMonth: string | null | undefined): PlanPatch => {
  if (installments === undefined && lastMonth === undefined) return { kind: "keep" };
  if (installments === null && lastMonth === null) return { kind: "drop" };
  if (installments != null && lastMonth != null) return { kind: "set", installments, lastMonth };
  throw AppError.invalid("last_month", "send installments and last_month together");
};

/** D35: Parar ends after this month, or after a month already paid ahead. */
export const stopMonth = (today: string, lastPaid: string | null): string => {
  const thisMonth = firstOf(today);
  if (lastPaid === null) return thisMonth;
  const paid = firstOf(lastPaid);
  return paid.localeCompare(thisMonth) > 0 ? paid : thisMonth;
};

export const billEnded = (): AppError => AppError.rule("bill-ended", "This bill ended before that month.");

/** D56: a month keeps its own amount, a skip, or both; neither is `DELETE`. */
export const checkMonth = (input: SetBillMonth): SetBillMonth => {
  if (input.amount == null) {
    if (!input.skipped) throw AppError.invalid("amount", "is required unless the month is skipped");
    return input;
  }
  if (new Money(input.amount).lte(0)) throw AppError.invalid("amount", "must be greater than zero");
  return { ...input, amount: checkMoney("amount", input.amount) };
};

/** D56: a conta fixa or parcelada owes `month` from `active_since`'s month, inside its run (D35). */
export const checkOccurrence = (
  bill: BillRun & { closing_day: number | null; active_since: string },
  month: string,
): void => {
  if (bill.closing_day !== null) {
    throw AppError.rule("card-month", "A card's fatura has no amount of its own per month.");
  }
  if (month < firstOf(bill.active_since) || !runsIn(bill, month)) {
    throw AppError.rule("month-outside-bill", "This bill owes nothing that month.");
  }
};
