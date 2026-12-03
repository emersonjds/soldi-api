import type { Decimal } from "decimal.js";

import { addMonths, earliest, firstOf, latest, monthEnd, yearOf } from "../../shared/calendar/calendar.ts";
import { AppError } from "../../shared/http/problem.ts";
import { Money, percent, roundMoney, type Spending, totals } from "../../shared/money/money.ts";
import type { CategoryKind } from "../categories/schemas.ts";
import type {
  CategoryGroup,
  CategoryReport,
  CategoryShare,
  SavingsMonth,
  SavingsTarget,
  SavingsYear,
  YearCard,
  YearGroup,
  YearReport,
} from "./schemas.ts";

/** `group_*`: the top-level (its parent, or itself); `savings`: it or its parent is `Economia`; `fatura_payment`: pays a card's fatura. */
export type CategorySum = {
  category_id: string;
  name: string;
  icon: string;
  color: string;
  kind: CategoryKind;
  month: string;
  amount: string;
  parent_id: string | null;
  group_name: string;
  group_icon: string;
  group_color: string;
  group_kind: CategoryKind;
  card_id: string | null;
  card_name: string | null;
  savings: boolean;
  cofrinho: boolean;
  fatura_payment: boolean;
};

/** `income` without resgates; `month` is its first day. */
export type MonthSaving = { month: string; income: string; deposited: string; withdrawn: string };

/** Both inclusive. */
export type DateRange = { from: string; to: string };

/** D54 */
type Flow = "income" | "spent" | "saved" | "withdrawn" | "ignored";

export const flow = (sum: CategorySum): Flow => {
  if (sum.fatura_payment) return "ignored";
  if (sum.kind === "bill" && (sum.savings || sum.cofrinho)) return "saved";
  if (sum.cofrinho) return "withdrawn";
  if (sum.kind === "income") return sum.savings ? "withdrawn" : "income";
  return "spent";
};

export const spending = (sums: CategorySum[]): Spending => {
  const total: Spending = { income: new Money(0), spent: new Money(0), saved: new Money(0) };
  for (const sum of sums) {
    const kind = flow(sum);
    if (kind === "income") total.income = total.income.plus(sum.amount);
    if (kind === "spent") total.spent = total.spent.plus(sum.amount);
    if (kind === "saved") total.saved = total.saved.plus(sum.amount);
    if (kind === "withdrawn") total.saved = total.saved.minus(sum.amount);
  }
  return total;
};

const groupId = (sum: CategorySum): string => sum.parent_id ?? sum.category_id;

const isShare = (kind: Flow): boolean => kind === "spent" || kind === "income";

/** Plain code-unit order, not locale order. */
const byText = (left: string, right: string): number => Number(left > right) - Number(left < right);

const add = (map: Map<string, Decimal>, key: string, amount: Decimal | string) => {
  map.set(key, (map.get(key) ?? new Money(0)).plus(amount));
};

const sumOf = (amounts: Decimal[]): Decimal => amounts.reduce((total, amount) => total.plus(amount), new Money(0));

/** SOL-30's bound. */
export const parseYear = (text: string): number => {
  const year = Number(text);
  if (!/^\d{4}$/.test(text) || year < 2000 || year > 2100) {
    throw AppError.invalid("year", "must be a year from 2000 to 2100");
  }
  return year;
};

/** `null` before the opening or after today's year. */
export const yearRange = (year: number, opening: string, today: string): DateRange | null => {
  const from = latest(`${year}-01-01`, opening);
  const to = `${year}-12-31`;
  return from <= to && year <= yearOf(today) ? { from, to } : null;
};

/** D31 */
export const countedRange = (year: number, opening: string, today: string): DateRange | null => {
  const range = yearRange(year, opening, today);
  if (range === null) return null;
  const to = earliest(range.to, monthEnd(today));
  return range.from <= to ? { from: range.from, to } : null;
};

type Merged = { sum: CategorySum; amount: Decimal };

type GroupTotal = Omit<CategoryGroup, "amount" | "pct" | "previous_amount" | "delta_pct"> & {
  total: Decimal;
  previous: Decimal;
};

/** `sums` hold `month` and the one before; only Gastos and Entradas (D54) are shares. */
export const categoryReport = (month: string, sums: CategorySum[]): CategoryReport => {
  const saved = spending(sums.filter((sum) => sum.month === month)).saved;
  const merged = new Map<string, Merged>();
  for (const sum of sums) {
    const kind = flow(sum);
    if (!isShare(kind)) continue;
    const key = `${sum.month} ${sum.category_id} ${kind}`;
    const row = merged.get(key);
    if (row === undefined) merged.set(key, { sum, amount: new Money(sum.amount) });
    else row.amount = row.amount.plus(sum.amount);
  }
  const rows = [...merged.values()];
  const previousGroup = new Map<string, Decimal>();
  const previousCategory = new Map<string, Decimal>();
  for (const { sum, amount } of rows.filter((row) => row.sum.month !== month)) {
    add(previousGroup, groupId(sum), amount);
    add(previousCategory, sum.category_id, amount);
  }
  const current = rows
    .filter((row) => row.sum.month === month)
    .sort(
      (left, right) =>
        right.amount.cmp(left.amount) ||
        byText(left.sum.name, right.sum.name) ||
        byText(left.sum.category_id, right.sum.category_id),
    );
  const groups: CategoryGroup[] = [];
  const shares = (section: Merged[]): [Decimal, CategoryShare[]] => {
    const total = sumOf(section.map((row) => row.amount));
    const sectionGroups: GroupTotal[] = [];
    for (const { sum, amount } of section) {
      const id = groupId(sum);
      let group = sectionGroups.find((candidate) => candidate.category_id === id);
      if (group === undefined) {
        group = {
          category_id: id,
          name: sum.group_name,
          icon: sum.group_icon,
          color: sum.group_color,
          kind: sum.group_kind,
          children: [],
          total: new Money(0),
          previous: previousGroup.get(id) ?? new Money(0),
        };
        sectionGroups.push(group);
      }
      group.total = group.total.plus(amount);
      if (sum.parent_id !== null) group.children.push(sum.category_id);
    }
    sectionGroups.sort((left, right) => right.total.cmp(left.total) || byText(left.name, right.name));
    for (const { total: groupTotal, previous, ...group } of sectionGroups) {
      groups.push({
        ...group,
        amount: groupTotal.toFixed(2),
        pct: percent(groupTotal, total) ?? "0.0",
        previous_amount: previous.toFixed(2),
        delta_pct: percent(groupTotal.minus(previous), previous),
      });
    }
    const categoryShares = section.map(({ sum, amount }) => {
      const previous = previousCategory.get(sum.category_id) ?? new Money(0);
      return {
        category_id: sum.category_id,
        name: sum.name,
        icon: sum.icon,
        color: sum.color,
        kind: sum.kind,
        parent_id: sum.parent_id,
        amount: amount.toFixed(2),
        pct: percent(amount, total) ?? "0.0",
        previous_amount: previous.toFixed(2),
        delta_pct: percent(amount.minus(previous), previous),
      };
    });
    return [total, categoryShares];
  };
  const [spentTotal, outflow] = shares(current.filter((row) => flow(row.sum) !== "income"));
  const [incomeTotal, income] = shares(current.filter((row) => flow(row.sum) === "income"));
  return {
    month: month.slice(0, 7),
    spent_total: spentTotal.toFixed(2),
    income_total: incomeTotal.toFixed(2),
    saved: saved.toFixed(2),
    spending: outflow,
    income,
    groups,
  };
};

const NO_SAVING = { income: "0", deposited: "0", withdrawn: "0" };

/** Newest first, empty months at zero; months after today's are a forecast (D16), left out of the totals. */
export const savingsYear = (year: number, range: DateRange | null, today: string, sums: MonthSaving[]): SavingsYear => {
  const byMonth = new Map(sums.map((sum) => [sum.month, sum]));
  const months: SavingsMonth[] = [];
  const past: { income: Decimal; deposited: Decimal; withdrawn: Decimal }[] = [];
  if (range !== null) {
    for (let month = firstOf(range.to); month >= firstOf(range.from); month = addMonths(month, -1)) {
      const found = byMonth.get(month) ?? NO_SAVING;
      const income = new Money(found.income);
      const deposited = new Money(found.deposited);
      const withdrawn = new Money(found.withdrawn);
      const saved = deposited.minus(withdrawn);
      const forecast = month > firstOf(today);
      if (!forecast) past.push({ income, deposited, withdrawn });
      months.push({
        month: month.slice(0, 7),
        income: income.toFixed(2),
        deposited: deposited.toFixed(2),
        withdrawn: withdrawn.toFixed(2),
        saved: saved.toFixed(2),
        rate_pct: percent(saved, income),
        forecast,
        note: null,
      });
    }
  }
  const incomeTotal = sumOf(past.map((month) => month.income));
  const depositedTotal = sumOf(past.map((month) => month.deposited));
  const withdrawnTotal = sumOf(past.map((month) => month.withdrawn));
  const savedTotal = depositedTotal.minus(withdrawnTotal);
  return {
    year,
    income_total: incomeTotal.toFixed(2),
    deposited_total: depositedTotal.toFixed(2),
    withdrawn_total: withdrawnTotal.toFixed(2),
    saved_total: savedTotal.toFixed(2),
    rate_pct: percent(savedTotal, incomeTotal),
    target: null,
    months,
  };
};

/** P5 (N4): half to even, floored at 0 and never capped, so a beaten target reads above 100. */
export const savingsTarget = (pct: string, incomeTotal: string, savedTotal: string): SavingsTarget => {
  const saved = new Money(savedTotal);
  const amount = roundMoney(new Money(pct).times(incomeTotal).div(100));
  const progress = percent(saved, amount);
  return {
    pct: new Money(pct).toFixed(2),
    amount: amount.toFixed(2),
    remaining: Money.max(amount.minus(saved), 0).toFixed(2),
    progress_pct: progress?.startsWith("-") ? "0.0" : progress,
    done: amount.gt(0) && saved.gte(amount),
  };
};

type Totaled<Row> = Omit<Row, "amount" | "pct"> & { total: Decimal };

const byAmount =
  <Row extends { name: string; total: Decimal }>(idOf: (row: Row) => string) =>
  (left: Row, right: Row): number =>
    right.total.cmp(left.total) || byText(left.name, right.name) || byText(idOf(left), idOf(right));

/** D54 */
export const yearReport = (year: number, range: DateRange | null, sums: CategorySum[]): YearReport => {
  const total = spending(sums);
  const byMonth = new Map<string, Decimal>();
  const byCard = new Map<string, Totaled<YearCard>>();
  const incomeGroups = new Map<string, Totaled<YearGroup>>();
  const spendingGroups = new Map<string, Totaled<YearGroup>>();
  for (const sum of sums) {
    const kind = flow(sum);
    if (!isShare(kind)) continue;
    const income = kind === "income";
    if (!income) {
      add(byMonth, sum.month, sum.amount);
      if (sum.card_id !== null) {
        const card = byCard.get(sum.card_id) ?? {
          card_id: sum.card_id,
          name: sum.card_name ?? "",
          total: new Money(0),
        };
        card.total = card.total.plus(sum.amount);
        byCard.set(sum.card_id, card);
      }
    }
    const byGroup = income ? incomeGroups : spendingGroups;
    const group = byGroup.get(groupId(sum)) ?? {
      category_id: groupId(sum),
      name: sum.group_name,
      icon: sum.group_icon,
      color: sum.group_color,
      total: new Money(0),
    };
    group.total = group.total.plus(sum.amount);
    byGroup.set(groupId(sum), group);
  }
  const topMonths = [...byMonth]
    .filter(([, spent]) => spent.gt(0))
    .sort(
      ([leftMonth, leftSpent], [rightMonth, rightSpent]) => rightSpent.cmp(leftSpent) || byText(leftMonth, rightMonth),
    )
    .slice(0, 3)
    .map(([month, spent]) => ({ month: month.slice(0, 7), spent: spent.toFixed(2) }));
  const cardRows = [...byCard.values()]
    .filter((card) => !card.total.isZero())
    .sort(byAmount<Totaled<YearCard>>((card) => card.card_id));
  const cardSpent = sumOf(cardRows.map((card) => card.total));
  const top = (byGroup: Map<string, Totaled<YearGroup>>, base: Decimal): YearGroup[] =>
    [...byGroup.values()]
      .sort(byAmount<Totaled<YearGroup>>((group) => group.category_id))
      .slice(0, 5)
      .map(({ total: groupTotal, ...group }) => ({
        ...group,
        amount: groupTotal.toFixed(2),
        pct: percent(groupTotal, base) ?? "0.0",
      }));
  return {
    year,
    first_month: range === null ? null : range.from.slice(0, 7),
    last_month: range === null ? null : range.to.slice(0, 7),
    totals: totals(total),
    top_months: topMonths,
    spending: top(spendingGroups, total.spent),
    income: top(incomeGroups, total.income),
    card_spent: cardSpent.toFixed(2),
    card_pct: percent(cardSpent, total.spent),
    cards: cardRows.map(({ total: cardTotal, ...card }) => ({ ...card, amount: cardTotal.toFixed(2) })),
  };
};
