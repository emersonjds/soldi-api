import { z } from "zod";

import { isDecimal } from "../../shared/money/money.ts";
import { isCalendarDate } from "../../shared/today/today.ts";

export const currency = z.enum(["BRL", "USD", "GBP", "EUR"]).meta({ id: "Currency" });

/** `rust_decimal::serde::str_option`: a decimal string; a JSON number is refused. */
export const decimal = z.string().refine(isDecimal, { message: "must be a decimal string" });

const calendarDate = z.string().meta({ format: "date" });

export const dateInput = calendarDate.refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" });

/** `null` on a field that cannot be cleared means absent, as serde reads `Option` without a nested one. */
export const updateSettingsBody = z
  .strictObject({
    opening_balance: decimal.nullish(),
    opening_date: dateInput.nullish(),
    tier_red: decimal.nullish(),
    tier_zero: decimal.nullish(),
    tier_yellow: decimal.nullish(),
    tier_green: decimal.nullish(),
    currency: currency.nullish(),
    savings_target_pct: decimal.nullish(),
    daily_estimate: decimal.nullish(),
    daily_estimate_on: z.boolean().nullish(),
  })
  .meta({ id: "UpdateSettings" });

export const settingsResponse = z
  .object({
    opening_balance: z.string(),
    opening_date: calendarDate,
    tier_red: z.string(),
    tier_zero: z.string(),
    tier_yellow: z.string(),
    tier_green: z.string(),
    currency,
    savings_target_pct: z.string().nullable(),
    daily_estimate: z.string().nullable(),
    daily_estimate_on: z.boolean(),
  })
  .meta({ id: "Settings" });

const suggestionSchema = z
  .object({ amount: z.string(), from: calendarDate, to: calendarDate })
  .meta({ id: "DailyEstimateSuggestion" });

export const suggestionResponse = suggestionSchema.nullable();

export type Settings = z.infer<typeof settingsResponse>;
export type UpdateSettings = z.infer<typeof updateSettingsBody>;
export type Suggestion = z.infer<typeof suggestionSchema>;
