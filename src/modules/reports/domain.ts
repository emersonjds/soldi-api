import type { Decimal } from "decimal.js";

import { Money } from "../../shared/money/money.ts";
import type { CategoryKind } from "../categories/schemas.ts";

/**
 * A category's total in one month; `month` is its first day. `group_*` describe its top-level category: its parent,
 * or itself. `savings`: its category or its parent is `Economia`; `cofrinho`: the entry has a `cofrinho_id`;
 * `fatura_payment`: the entry pays a card's fatura.
 */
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

/** What an entry is to its month (D54). */
type Flow = "income" | "spent" | "saved" | "withdrawn" | "ignored";

const flow = (sum: CategorySum): Flow => {
  if (sum.fatura_payment) return "ignored";
  if (sum.kind === "bill" && (sum.savings || sum.cofrinho)) return "saved";
  if (sum.cofrinho) return "withdrawn";
  if (sum.kind === "income") return sum.savings ? "withdrawn" : "income";
  return "spent";
};

/** Entradas (resgates out), Gastos and Guardado (deposits − resgates) of a month (D54). */
export type Spending = { income: Decimal; spent: Decimal; saved: Decimal };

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

/** `Spending::totals`, as `soldi_types::money` serializes it. */
export const totals = ({ income, spent, saved }: Spending) => ({
  income: income.toFixed(2),
  spent: spent.toFixed(2),
  saved: saved.toFixed(2),
  performance: income.minus(spent).minus(saved).toFixed(2),
});

/** `part` as a percentage of `whole` with one decimal, half to even; none when `whole` is 0. */
export const percent = (part: Decimal, whole: Decimal): string | null =>
  whole.isZero() ? null : new Money(part).times(100).div(whole).toFixed(1);
