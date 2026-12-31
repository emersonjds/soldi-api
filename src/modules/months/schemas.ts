import { z } from "zod";

import { uuid, uuidInput } from "../../shared/uuid/uuid.ts";
import { transactionResponse } from "../transactions/schemas.ts";

const calendarDate = z.string().meta({ format: "date" });

const tier = z.enum(["red", "light_red", "yellow", "light_green", "green"]).meta({ id: "Tier" });

export const monthParams = z.object({ month: z.string() });

export const monthRangeQuery = z.object({ from: z.string(), to: z.string() });

export const faturaParams = z.object({ month: z.string(), card_id: uuidInput });

export const updateMonthNoteBody = z.strictObject({ note: z.string() }).meta({ id: "UpdateMonthNote" });

const daySchema = z
  .object({
    date: calendarDate,
    income: z.string(),
    withdrawn: z.string(),
    bills: z.string(),
    daily: z.string(),
    previsto: z.string(),
    balance: z.string(),
    tier,
    projected_balance: z.string(),
    projected_tier: tier,
    is_today: z.boolean(),
    is_future: z.boolean(),
  })
  .meta({ id: "Day" });

const billOfMonthSchema = z.object({
  bill_id: uuid,
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  amount: z.string(),
  due_date: calendarDate,
  paid: z.boolean(),
  payment_date: calendarDate.nullable(),
  transaction_id: uuid.nullable(),
  overdue: z.boolean(),
  lands_on: calendarDate.nullable(),
  is_card: z.boolean(),
  installment: z.int().nullable(),
  installments: z.int().nullable(),
  variable: z.boolean(),
  adjusted: z.boolean(),
  skipped: z.boolean(),
});

export const totalsSchema = z
  .object({
    income: z.string(),
    spent: z.string(),
    saved: z.string(),
    performance: z.string(),
  })
  .meta({ id: "Totals" });

const savingsSchema = z.object({ saved: z.string(), rate_pct: z.string().nullable() });

const monthViewFields = {
  month: z.string(),
  days: z.array(daySchema),
  balance_today: z.string(),
  balance_today_tier: tier,
  totals: totalsSchema,
  projected_balance: z.string(),
  projected_tier: tier,
};

const monthViewSchema = z.object({
  ...monthViewFields,
  bills_of_month: z.array(billOfMonthSchema),
  savings: savingsSchema,
});

export const monthViewResponse = z
  .object({
    ...monthViewFields,
    bills_of_month: z.array(
      billOfMonthSchema
        .partial({ payment_date: true, transaction_id: true, lands_on: true, installment: true, installments: true })
        .meta({ id: "BillOfMonth" }),
    ),
    savings: savingsSchema.partial({ rate_pct: true }).meta({ id: "MonthSavings" }),
  })
  .meta({ id: "MonthView" });

/** SOL-253: the planilha's months and their entries, newest entry first. */
export const monthRangeResponse = z
  .object({ months: z.array(monthViewResponse), transactions: z.array(transactionResponse) })
  .meta({ id: "MonthRange" });

const faturaAheadSchema = z.object({ month: z.string(), total: z.string() }).meta({ id: "FaturaAhead" });

export const cardFaturaResponse = z
  .object({
    month: z.string(),
    total: z.string(),
    carried: z.string(),
    paid: z.string(),
    entries: z.array(transactionResponse),
    ahead: z.array(faturaAheadSchema),
  })
  .meta({ id: "CardFatura" });

export const forecastResponse = z
  .object({
    today: calendarDate,
    days: z.array(
      z.object({ date: calendarDate, projected_balance: z.string(), projected_tier: tier }).meta({ id: "ForecastDay" }),
    ),
  })
  .meta({ id: "Forecast" });

export type Tier = z.infer<typeof tier>;
export type Day = z.infer<typeof daySchema>;
export type BillOfMonth = z.infer<typeof billOfMonthSchema>;
export type MonthView = z.infer<typeof monthViewSchema>;
export type CardFatura = z.infer<typeof cardFaturaResponse>;
export type Forecast = z.infer<typeof forecastResponse>;
export type UpdateMonthNote = z.infer<typeof updateMonthNoteBody>;
export type MonthRange = z.infer<typeof monthRangeResponse>;
