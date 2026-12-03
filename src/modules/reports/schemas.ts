import { z } from "zod";

import { uuid } from "../../shared/uuid/uuid.ts";
import { categoryKind } from "../categories/schemas.ts";
import { totalsSchema } from "../months/schemas.ts";

export const monthQuery = z.object({ month: z.string() });

export const yearQuery = z.object({ year: z.string() });

const categoryShareSchema = z.object({
  category_id: uuid,
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  kind: categoryKind,
  parent_id: uuid.nullable(),
  amount: z.string(),
  pct: z.string(),
  previous_amount: z.string(),
  delta_pct: z.string().nullable(),
});

const categoryGroupSchema = z.object({
  category_id: uuid,
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  kind: categoryKind,
  amount: z.string(),
  pct: z.string(),
  previous_amount: z.string(),
  delta_pct: z.string().nullable(),
  children: z.array(uuid),
});

const categoryReportFields = {
  month: z.string(),
  spent_total: z.string(),
  income_total: z.string(),
  saved: z.string(),
};

const categoryReportSchema = z.object({
  ...categoryReportFields,
  spending: z.array(categoryShareSchema),
  income: z.array(categoryShareSchema),
  groups: z.array(categoryGroupSchema),
});

const savingsMonthSchema = z.object({
  month: z.string(),
  income: z.string(),
  deposited: z.string(),
  withdrawn: z.string(),
  saved: z.string(),
  rate_pct: z.string().nullable(),
  forecast: z.boolean(),
  note: z.string().nullable(),
});

const savingsTargetSchema = z.object({
  pct: z.string(),
  amount: z.string(),
  remaining: z.string(),
  progress_pct: z.string().nullable(),
  done: z.boolean(),
});

const savingsYearFields = {
  year: z.int(),
  income_total: z.string(),
  deposited_total: z.string(),
  withdrawn_total: z.string(),
  saved_total: z.string(),
};

const savingsYearSchema = z.object({
  ...savingsYearFields,
  rate_pct: z.string().nullable(),
  target: savingsTargetSchema.nullable(),
  months: z.array(savingsMonthSchema),
});

const yearMonthSchema = z.object({ month: z.string(), spent: z.string() }).meta({ id: "YearMonth" });

const yearGroupSchema = z
  .object({
    category_id: uuid,
    name: z.string(),
    icon: z.string(),
    color: z.string(),
    amount: z.string(),
    pct: z.string(),
  })
  .meta({ id: "YearGroup" });

const yearCardSchema = z.object({ card_id: uuid, name: z.string(), amount: z.string() }).meta({ id: "YearCard" });

const yearReportSchema = z.object({
  year: z.int(),
  first_month: z.string().nullable(),
  last_month: z.string().nullable(),
  totals: totalsSchema,
  top_months: z.array(yearMonthSchema),
  spending: z.array(yearGroupSchema),
  income: z.array(yearGroupSchema),
  card_spent: z.string(),
  card_pct: z.string().nullable(),
  cards: z.array(yearCardSchema),
});

/** utoipa leaves the `Option` fields out of `required`; they are always sent, `null` when unset. */
const categoryShareResponse = categoryShareSchema
  .partial({ parent_id: true, delta_pct: true })
  .meta({ id: "CategoryShare" });

export const categoryReportResponse = z
  .object({
    ...categoryReportFields,
    spending: z.array(categoryShareResponse),
    income: z.array(categoryShareResponse),
    groups: z.array(categoryGroupSchema.partial({ delta_pct: true }).meta({ id: "CategoryGroup" })),
  })
  .meta({ id: "CategoryReport" });

export const savingsYearResponse = z
  .object({
    ...savingsYearFields,
    rate_pct: z.string().nullish(),
    target: savingsTargetSchema.partial({ progress_pct: true }).meta({ id: "SavingsTarget" }).nullish(),
    months: z.array(savingsMonthSchema.partial({ rate_pct: true, note: true }).meta({ id: "SavingsMonth" })),
  })
  .meta({ id: "SavingsYear" });

export const yearReportResponse = yearReportSchema
  .partial({ first_month: true, last_month: true, card_pct: true })
  .meta({ id: "YearReport" });

export type CategoryShare = z.infer<typeof categoryShareSchema>;
export type CategoryGroup = z.infer<typeof categoryGroupSchema>;
export type CategoryReport = z.infer<typeof categoryReportSchema>;
export type SavingsMonth = z.infer<typeof savingsMonthSchema>;
export type SavingsTarget = z.infer<typeof savingsTargetSchema>;
export type SavingsYear = z.infer<typeof savingsYearSchema>;
export type YearCard = z.infer<typeof yearCardSchema>;
export type YearGroup = z.infer<typeof yearGroupSchema>;
export type YearReport = z.infer<typeof yearReportSchema>;
