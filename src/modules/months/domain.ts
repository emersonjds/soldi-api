import { Decimal } from "decimal.js";

import {
  addMonths,
  dueDate,
  earliest,
  faturaDue,
  firstOf,
  horizonEnd,
  installmentOf,
  latest,
  monthEnd,
  monthOf,
  runsIn,
  utcDay,
  yearOf,
} from "../../shared/calendar/calendar.ts";
import { AppError } from "../../shared/http/problem.ts";
import { Money, percent, type Spending, totals } from "../../shared/money/money.ts";
import type { CategoryKind } from "../categories/schemas.ts";
import type { Settings } from "../settings/schemas.ts";
import type { Transaction } from "../transactions/schemas.ts";
import type { BillOfMonth, CardFatura, Day, Forecast, MonthView, Tier } from "./schemas.ts";

/** `withdrawn` marks the resgates' sum, `card_id` the spends on a card (D28). */
export type DaySum = { date: string; kind: CategoryKind; withdrawn: boolean; card_id: string | null; amount: string };

/** Carries the São Paulo day it started owing; a card has a `closing_day` and no `amount` (D28). */
export type MonthBill = {
  id: string;
  name: string;
  icon: string;
  color: string;
  amount: string | null;
  due_day: number;
  closing_day: number | null;
  active_since: string;
  last_month: string | null;
  installments: number | null;
  variable: boolean;
};

/** `month` is the first day of the paid month, `date` the day the money moves (SOL-290). */
export type Payment = { bill_id: string; transaction_id: string; amount: string; date: string; month: string };

export type BillMonth = { bill_id: string; month: string; amount: string | null; skipped: boolean };

/** `bill id|first day of the month` (D56). */
export type BillMonths = Map<string, BillMonth>;

/** `card id|first day of the due month` (D28). */
export type Faturas = Map<string, Decimal>;

const monthKey = (billId: string, month: string): string => `${billId}|${month}`;

const zeroOr = (sums: Map<string, Decimal>, key: string): Decimal => sums.get(key) ?? new Money(0);

export const billMonths = (rows: BillMonth[]): BillMonths =>
  new Map(rows.map((row) => [monthKey(row.bill_id, row.month), row]));

/** `month` is its first day; `sums` from `opening_date` (cards from `cardsFrom`), `payments` and `billMonths` from its month (D54). */
export type MonthInput = {
  month: string;
  settings: Settings;
  sums: DaySum[];
  bills: MonthBill[];
  billMonths: BillMonth[];
  payments: Payment[];
  spending: Spending;
  today: string;
};

type Flows = { income: Decimal; withdrawn: Decimal; bills: Decimal; daily: Decimal };

const noFlows = (): Flows => ({
  income: new Money(0),
  withdrawn: new Money(0),
  bills: new Money(0),
  daily: new Money(0),
});

const net = (flow: Flows): Decimal => flow.income.minus(flow.bills).minus(flow.daily).plus(flow.withdrawn);

const money = (value: Decimal): string => value.toFixed(2);

const nextDay = (date: string): string => utcDay(yearOf(date), monthOf(date), Number(date.slice(8, 10)) + 1);

export const tier = (balance: Decimal, thresholds: Settings): Tier => {
  if (balance.lt(thresholds.tier_red)) return "red";
  if (balance.lt(thresholds.tier_zero)) return "light_red";
  if (balance.lt(thresholds.tier_yellow)) return "yellow";
  if (balance.lt(thresholds.tier_green)) return "light_green";
  return "green";
};

type Unpaid = { bill: MonthBill; amount: Decimal; dueDate: string; landsOn: string };

/** The earliest spend a fatura due on or after `opening` can hold (D28). */
export const cardsFrom = (opening: string): string => addMonths(firstOf(opening), -2);

/** D28: each card's fatura by card and due month. D30a: a fatura paid below its sum carries the rest into the next. */
export const faturas = (bills: MonthBill[], sums: DaySum[], payments: Payment[]): Faturas => {
  const found: Faturas = new Map();
  const walk: { card: string; month: string }[] = [];
  const add = (card: string, month: string, amount: Decimal | string) => {
    const key = monthKey(card, month);
    if (!found.has(key)) walk.push({ card, month });
    found.set(key, zeroOr(found, key).plus(amount));
  };
  for (const sum of sums) {
    const card = bills.find((bill) => bill.id === sum.card_id);
    if (card?.closing_day == null) continue;
    add(card.id, firstOf(faturaDue(sum.date, card.closing_day, card.due_day)), sum.amount);
  }
  const paid: Faturas = new Map();
  for (const payment of payments) {
    const key = monthKey(payment.bill_id, payment.month);
    paid.set(key, zeroOr(paid, key).plus(payment.amount));
  }
  const byKey = (left: { card: string; month: string }, right: { card: string; month: string }) =>
    monthKey(left.card, left.month).localeCompare(monthKey(right.card, right.month));
  walk.sort(byKey);
  // Walked by (card, month): a carry lands after the key that made it, and `for…of` reads the live array.
  for (const { card, month } of walk) {
    const key = monthKey(card, month);
    const paidAmount = paid.get(key);
    if (paidAmount === undefined) continue;
    const rest = Decimal.max(zeroOr(found, key).minus(paidAmount), 0);
    if (rest.gt(0)) {
      add(card, addMonths(month, 1), rest);
      walk.sort(byKey);
    }
  }
  return found;
};

/** SOL-119 */
export const FATURAS_AHEAD = 6;

export const checkOpening = (month: string, opening: string): void => {
  if (month < firstOf(opening)) throw AppError.rule("month-before-opening", "The month is before the opening date.");
};

/** SOL-119: `month` is its first day. */
export const cardFatura = (
  card: MonthBill,
  month: string,
  all: Faturas,
  payments: Payment[],
  entries: Transaction[],
): CardFatura => {
  const totalIn = (due: string): Decimal => zeroOr(all, monthKey(card.id, due));
  const paidIn = (due: string): Decimal =>
    payments
      .filter((payment) => payment.bill_id === card.id && payment.month === due)
      .reduce((sum, payment) => sum.plus(payment.amount), new Money(0));
  // D30a, as `faturas` does: only a partial payment carries; an unpaid month is its own D17 row.
  const last = addMonths(month, -1);
  const carried = paidIn(last).gt(0) ? Decimal.max(totalIn(last).minus(paidIn(last)), 0) : new Money(0);
  return {
    month: month.slice(0, 7),
    total: money(totalIn(month)),
    carried: money(carried),
    paid: money(paidIn(month)),
    entries: entries.filter(
      (entry) => card.closing_day !== null && firstOf(faturaDue(entry.date, card.closing_day, card.due_day)) === month,
    ),
    ahead: Array.from({ length: FATURAS_AHEAD }, (_slot, index) => {
      const ahead = addMonths(month, index + 1);
      return { month: ahead.slice(0, 7), total: money(totalIn(ahead)) };
    }),
  };
};

/** D56 */
const amountIn = (bill: MonthBill, all: Faturas, overrides: BillMonths, month: string): Decimal => {
  const own = overrides.get(monthKey(bill.id, month))?.amount ?? bill.amount;
  return own === null ? zeroOr(all, monthKey(bill.id, month)) : new Money(own);
};

const skipped = (overrides: BillMonths, bill: MonthBill, month: string): boolean =>
  overrides.get(monthKey(bill.id, month))?.skipped === true;

/** D35 */
const installmentIn = (bill: MonthBill, due: string): number | null =>
  bill.last_month === null || bill.installments === null
    ? null
    : installmentOf(firstOf(due), bill.last_month, bill.installments);

/** D17, D35, D28, D56 */
const owed = (bill: MonthBill, amount: Decimal, due: string, opening: string, overrides: BillMonths): boolean =>
  due >= opening &&
  (bill.closing_day === null ? due >= bill.active_since : amount.gt(0)) &&
  runsIn(bill, firstOf(due)) &&
  !skipped(overrides, bill, firstOf(due));

/** No bill or entry is older; an opening date stored before the 2000 to 2100 check can be. */
const FIRST_MONTH = "2000-01-01";

/** D17: each owed, unpaid month of `bills` from the opening date's month to `to`'s, oldest first; it lands on `max(due, today)`. */
const unpaid = (
  bills: MonthBill[],
  all: Faturas,
  overrides: BillMonths,
  payments: Payment[],
  opening: string,
  today: string,
  to: string,
): Unpaid[] => {
  const paid = new Set(payments.map((payment) => monthKey(payment.bill_id, payment.month)));
  const found: Unpaid[] = [];
  for (let month = latest(firstOf(opening), FIRST_MONTH); month <= to; month = addMonths(month, 1)) {
    for (const bill of bills) {
      const due = dueDate(month, bill.due_day);
      const amount = amountIn(bill, all, overrides, month);
      if (owed(bill, amount, due, opening, overrides) && !paid.has(monthKey(bill.id, month))) {
        found.push({ bill, amount, dueDate: due, landsOn: latest(due, today) });
      }
    }
  }
  return found;
};

/** D55: the due dates in `(after, today]` of a fixed-amount conta fixa; never a card or a variable one. */
export const autoPaid = (
  bill: MonthBill,
  overrides: BillMonths,
  after: string,
  opening: string,
  today: string,
): string[] => {
  if (bill.amount === null || bill.closing_day !== null || bill.variable) return [];
  const amount = new Money(bill.amount);
  const dates: string[] = [];
  for (let month = firstOf(after); month <= today; month = addMonths(month, 1)) {
    const due = dueDate(month, bill.due_day);
    if (after < due && due <= today && owed(bill, amount, due, opening, overrides)) dates.push(due);
  }
  return dates;
};

const NEXT_DUE_MONTHS = 12;

/** SOL-197: the first owed, unpaid due date after `today` of a conta fixa, with that month's amount, or an earlier payment dated after `today` (SOL-290); never a card. */
export const nextDue = (
  bill: MonthBill,
  overrides: BillMonths,
  payments: Payment[],
  opening: string,
  today: string,
): { date: string; amount: string } | null => {
  if (bill.closing_day !== null) return null;
  const own = payments.filter((payment) => payment.bill_id === bill.id);
  const paid = new Set(own.map((payment) => payment.month));
  const [scheduled] = own
    .filter((payment) => payment.date > today)
    .map(({ date, amount }) => ({ date, amount }))
    .sort((left, right) => left.date.localeCompare(right.date));
  const horizon = addMonths(firstOf(today), NEXT_DUE_MONTHS);
  const end = bill.last_month !== null && bill.last_month < horizon ? bill.last_month : horizon;
  for (let month = firstOf(today); month <= end; month = addMonths(month, 1)) {
    const due = dueDate(month, bill.due_day);
    const amount = amountIn(bill, new Map(), overrides, month);
    if (due > today && !paid.has(month) && owed(bill, amount, due, opening, overrides)) {
      return scheduled !== undefined && scheduled.date <= due ? scheduled : { date: due, amount: amount.toFixed(2) };
    }
  }
  return scheduled ?? null;
};

/** What `late` took before `from`, and what it takes on each day `from..=to`. */
const landing = (late: Unpaid[], from: string, to: string): [Decimal, Map<string, Decimal>] => {
  let before: Decimal = new Money(0);
  const on = new Map<string, Decimal>();
  for (const month of late) {
    if (month.landsOn < from) before = before.plus(month.amount);
    else if (month.landsOn <= to) on.set(month.landsOn, zeroOr(on, month.landsOn).plus(month.amount));
  }
  return [before, on];
};

/** SOL-164 R1: what the Diário previsto adds on `date`, on top of the cash `daily` typed for it. */
const previstoOn = (settings: Settings, today: string, date: string, daily: Decimal): Decimal =>
  settings.daily_estimate !== null && settings.daily_estimate_on && date > today && date >= settings.opening_date
    ? Decimal.max(new Money(settings.daily_estimate).minus(daily), 0)
    : new Money(0);

/** R2 */
const estimatedBefore = (settings: Settings, today: string, flows: Map<string, Flows>, from: string): Decimal => {
  let estimated: Decimal = new Money(0);
  if (!settings.daily_estimate_on) return estimated;
  for (let date = latest(nextDay(today), settings.opening_date); date < from; date = nextDay(date)) {
    estimated = estimated.plus(previstoOn(settings, today, date, flows.get(date)?.daily ?? new Money(0)));
  }
  return estimated;
};

/** A card's spends left to its faturas. */
const flowsByDay = (sums: DaySum[], bills: MonthBill[], opening: string): Map<string, Flows> => {
  const cards = new Set(bills.filter((bill) => bill.closing_day !== null).map((bill) => bill.id));
  const flows = new Map<string, Flows>();
  for (const sum of sums) {
    if (sum.date < opening || (sum.card_id !== null && cards.has(sum.card_id))) continue;
    const flow = flows.get(sum.date) ?? noFlows();
    if (sum.kind === "income" && sum.withdrawn) flow.withdrawn = flow.withdrawn.plus(sum.amount);
    else if (sum.kind === "income") flow.income = flow.income.plus(sum.amount);
    else if (sum.kind === "bill") flow.bills = flow.bills.plus(sum.amount);
    else flow.daily = flow.daily.plus(sum.amount);
    flows.set(sum.date, flow);
  }
  return flows;
};

const balanceOver = (settings: Settings, flows: Map<string, Flows>, through: (date: string) => boolean): Decimal =>
  [...flows].reduce(
    (balance, [date, flow]) => (through(date) ? balance.plus(net(flow)) : balance),
    new Money(settings.opening_balance),
  );

const billRow = (bill: MonthBill, due: string) => ({
  bill_id: bill.id,
  name: bill.name,
  icon: bill.icon,
  color: bill.color,
  due_date: due,
  is_card: bill.closing_day !== null,
  installment: installmentIn(bill, due),
  installments: bill.installments,
  variable: bill.variable,
});

const paidRow = (bill: MonthBill, payment: Payment): BillOfMonth => ({
  ...billRow(bill, dueDate(payment.month, bill.due_day)),
  amount: money(new Money(payment.amount)),
  paid: true,
  payment_date: payment.date,
  transaction_id: payment.transaction_id,
  overdue: false,
  lands_on: null,
  adjusted: false,
  skipped: false,
});

/** The opening balance stands before the opening date's entries, and on the days before it. */
export const monthView = (input: MonthInput): MonthView => {
  const { month, settings, sums, bills, payments, today } = input;
  const overrides = billMonths(input.billMonths);
  const all = faturas(bills, sums, payments);
  const flows = flowsByDay(sums, bills, settings.opening_date);
  const end = monthEnd(month);
  const todayOrEnd = earliest(today, end);
  const balanceToday = balanceOver(settings, flows, (date) => date <= todayOrEnd);
  const unpaidMonths = unpaid(bills, all, overrides, payments, settings.opening_date, today, end);
  const current = month <= today && today <= end;
  const carried = unpaidMonths
    .filter((late) => current && late.dueDate < month)
    .map(
      (late): BillOfMonth => ({
        ...billRow(late.bill, late.dueDate),
        amount: money(late.amount),
        paid: false,
        payment_date: null,
        transaction_id: null,
        overdue: true,
        lands_on: late.landsOn,
        adjusted: overrides.get(monthKey(late.bill.id, firstOf(late.dueDate)))?.amount != null,
        skipped: false,
      }),
    );
  // SOL-290: an earlier month whose money has not moved yet.
  const scheduled = bills
    .flatMap((bill) =>
      payments
        .filter((paid) => current && paid.bill_id === bill.id && paid.month < month && paid.date > today)
        .map((paid) => paidRow(bill, paid)),
    )
    .sort((left, right) => left.due_date.localeCompare(right.due_date));
  const own = bills.flatMap((bill): BillOfMonth[] => {
    const payment = payments.find((paid) => paid.bill_id === bill.id && paid.month === month);
    if (payment !== undefined) return [paidRow(bill, payment)];
    if (!runsIn(bill, month)) return [];
    const due = dueDate(month, bill.due_day);
    const amount = amountIn(bill, all, overrides, month);
    if (bill.closing_day !== null && amount.isZero()) return [];
    const open = owed(bill, amount, due, settings.opening_date, overrides);
    const set = overrides.get(monthKey(bill.id, month));
    const landsOn = latest(due, today);
    return [
      {
        ...billRow(bill, due),
        amount: money(amount),
        paid: false,
        payment_date: null,
        transaction_id: null,
        overdue: open && due < today,
        lands_on: open && landsOn <= end ? landsOn : null,
        adjusted: set?.amount != null,
        skipped: set?.skipped === true,
      },
    ];
  });
  const billsOfMonth = [...carried, ...scheduled, ...own];
  const [landedBefore, lands] = landing(unpaidMonths, month, end);
  let pending = landedBefore;
  let estimated = estimatedBefore(settings, today, flows, month);
  let balance = balanceOver(settings, flows, (date) => date < month);
  const days: Day[] = [];
  for (let date = month; date <= end; date = nextDay(date)) {
    const flow = flows.get(date) ?? noFlows();
    balance = balance.plus(net(flow));
    pending = pending.plus(lands.get(date) ?? new Money(0));
    const previsto = previstoOn(settings, today, date, flow.daily);
    estimated = estimated.plus(previsto);
    const projected = balance.minus(pending).minus(estimated);
    days.push({
      date,
      income: money(flow.income),
      withdrawn: money(flow.withdrawn),
      bills: money(flow.bills),
      daily: money(flow.daily),
      previsto: money(previsto),
      balance: money(balance),
      tier: tier(balance, settings),
      projected_balance: money(projected),
      projected_tier: tier(projected, settings),
      is_today: date === today,
      is_future: date > today,
    });
  }
  const projected =
    today <= end
      ? balance.minus(pending).minus(estimated)
      : billsOfMonth.filter((row) => row.overdue).reduce((left, row) => left.minus(row.amount), balance);
  return {
    month: month.slice(0, 7),
    days,
    balance_today: money(balanceToday),
    balance_today_tier: tier(balanceToday, settings),
    totals: totals(input.spending),
    projected_balance: money(projected),
    projected_tier: tier(projected, settings),
    bills_of_month: billsOfMonth,
    savings: { saved: money(input.spending.saved), rate_pct: percent(input.spending.saved, input.spending.income) },
  };
};

/** `sums` cover the opening date (a card's spends `cardsFrom` it) to `horizonEnd(today)`, `payments` and `billMonths` the opening date's month to it. */
export type ForecastInput = {
  settings: Settings;
  sums: DaySum[];
  bills: MonthBill[];
  billMonths: BillMonth[];
  payments: Payment[];
  today: string;
};

/** D16, D17: from today (or the opening date, when later) to `horizonEnd`, every unpaid month landed. */
export const forecast = (input: ForecastInput): Forecast => {
  const { settings, sums, bills, payments, today } = input;
  const overrides = billMonths(input.billMonths);
  const all = faturas(bills, sums, payments);
  const flows = flowsByDay(sums, bills, settings.opening_date);
  const from = latest(today, settings.opening_date);
  const to = horizonEnd(today);
  const unpaidMonths = unpaid(bills, all, overrides, payments, settings.opening_date, today, to);
  const [landedBefore, lands] = landing(unpaidMonths, from, to);
  let pending = landedBefore;
  let estimated = estimatedBefore(settings, today, flows, from);
  let balance = balanceOver(settings, flows, (date) => date < from);
  const days: Forecast["days"] = [];
  for (let date = from; date <= to; date = nextDay(date)) {
    const flow = flows.get(date) ?? noFlows();
    balance = balance.plus(net(flow));
    pending = pending.plus(lands.get(date) ?? 0);
    estimated = estimated.plus(previstoOn(settings, today, date, flow.daily));
    const projected = balance.minus(pending).minus(estimated);
    days.push({ date, projected_balance: money(projected), projected_tier: tier(projected, settings) });
  }
  return { today, days };
};
