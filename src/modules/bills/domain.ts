import { addMonths, type BillRun, firstOf, runsIn } from "../../shared/calendar/calendar.ts";
import { AppError, rejectNul, trim } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { CreateBill, SetBillMonth } from "./schemas.ts";

const inRange = (value: number, low: number, high: number): boolean => value >= low && value <= high;

/** D28 */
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
  if (bill.credit_limit != null) {
    if (closingDay === null) throw AppError.invalid(field("credit_limit"), "only a card has a limit");
    if (new Money(bill.credit_limit).lte(0)) throw AppError.invalid(field("credit_limit"), "must be greater than zero");
    checkMoney(field("credit_limit"), bill.credit_limit);
  }
  if (bill.network != null && closingDay === null) {
    throw AppError.invalid(field("network"), "only a card has a network");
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

/** D35 */
export const checkPlan = (installments: number, lastMonth: string, thisMonth: string): void => {
  const latest = addMonths(thisMonth, installments);
  if (lastMonth !== firstOf(lastMonth) || lastMonth < thisMonth || lastMonth > latest) {
    throw AppError.invalid("last_month", "must be a month from now to the last parcela");
  }
};

export type PlanPatch = { kind: "keep" } | { kind: "drop" } | { kind: "set"; installments: number; lastMonth: string };

/** D46 */
export const planPatch = (installments: number | null | undefined, lastMonth: string | null | undefined): PlanPatch => {
  if (installments === undefined && lastMonth === undefined) return { kind: "keep" };
  if (installments === null && lastMonth === null) return { kind: "drop" };
  if (installments != null && lastMonth != null) return { kind: "set", installments, lastMonth };
  throw AppError.invalid("last_month", "send installments and last_month together");
};

/** D35: Parar. */
export const stopMonth = (today: string, lastPaid: string | null): string => {
  const thisMonth = firstOf(today);
  if (lastPaid === null) return thisMonth;
  const paid = firstOf(lastPaid);
  return paid.localeCompare(thisMonth) > 0 ? paid : thisMonth;
};

const MAX_BILLS = 300;

/** Archived ones count; `adding` more must still fit. */
export const checkBillRoom = (held: number, adding: number): void => {
  if (held + adding > MAX_BILLS) {
    throw AppError.rule(
      "bill-limit",
      "Sua conta chegou ao limite de 300 contas fixas e cartões, contando os arquivados.",
    );
  }
};

/** D56: neither is `DELETE`. */
export const checkMonth = (input: SetBillMonth): SetBillMonth => {
  if (input.amount == null) {
    if (!input.skipped) throw AppError.invalid("amount", "is required unless the month is skipped");
    return input;
  }
  if (new Money(input.amount).lte(0)) throw AppError.invalid("amount", "must be greater than zero");
  return { ...input, amount: checkMoney("amount", input.amount) };
};

/** D56, D35 */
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
