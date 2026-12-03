import { z } from "zod";

import { isDecimal } from "../../shared/money/money.ts";
import { isCalendarDate } from "../../shared/today/today.ts";
import { uuid, uuidInput } from "../../shared/uuid/uuid.ts";
import { categoryKind, categoryResponse } from "../categories/schemas.ts";

/** `rust_decimal::serde::str`: a decimal string; a JSON number is refused. */
export const decimal = z.string().refine(isDecimal, { message: "must be a decimal string" });

export const calendarDate = z.string().meta({ format: "date" });

export const dateInput = calendarDate.refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" });

export const repeatEvery = z.enum(["month", "week", "year", "day"]).meta({ id: "RepeatEvery" });

export const scope = z.enum(["this", "following", "all"]).meta({ id: "Scope" });

const seriesLength = z.int().min(2, { error: "must be 2 to 60" }).max(60, { error: "must be 2 to 60" });

export const createTransactionBody = z
  .strictObject({
    date: dateInput,
    amount: decimal,
    kind: categoryKind,
    category_id: uuidInput,
    note: z.string().nullish(),
    repeat_months: seriesLength.nullish(),
    repeat_every: repeatEvery.nullish(),
    installments: seriesLength.nullish(),
    first_installment: z
      .int()
      .min(1, { error: "must be 1 to installments" })
      .max(60, { error: "must be 1 to installments" })
      .nullish(),
    open_ended: z.boolean().optional(),
    card_id: uuidInput.nullish(),
  })
  .meta({ id: "CreateTransaction" });

/** `null` on `note` or `card_id` clears it; on the other fields it means absent. */
export const updateTransactionBody = z
  .strictObject({
    date: dateInput.nullish(),
    amount: decimal.nullish(),
    kind: categoryKind.nullish(),
    category_id: uuidInput.nullish(),
    note: z.string().nullish(),
    repeat_months: seriesLength.nullish(),
    repeat_every: repeatEvery.nullish(),
    open_ended: z.boolean().nullish(),
    card_id: uuidInput.nullish(),
  })
  .meta({ id: "UpdateTransaction" });

export const listQuery = z.object({ month: z.string(), category_id: uuidInput.optional() });

export const periodQuery = z.object({ period: z.string() });

export const idParams = z.object({ id: uuidInput });

export const scopeQuery = z.object({ scope: scope.optional() });

const seriesSchema = z
  .object({
    id: uuid,
    position: z.int(),
    total: z.int(),
    last_date: calendarDate,
    every: repeatEvery,
    open_ended: z.boolean(),
  })
  .meta({ id: "TransactionSeries" });

const transactionSchema = z.object({
  id: uuid,
  date: calendarDate,
  amount: z.string(),
  kind: categoryKind,
  category: categoryResponse,
  note: z.string().nullable(),
  recurring_bill_id: uuid.nullable(),
  cofrinho_id: uuid.nullable(),
  series: seriesSchema.nullable(),
  card_id: uuid.nullable(),
});

/** utoipa leaves the `Option` fields out of `required`; they are always sent, `null` when unset. */
export const transactionResponse = transactionSchema
  .partial({
    note: true,
    recurring_bill_id: true,
    cofrinho_id: true,
    series: true,
    card_id: true,
  })
  .meta({ id: "Transaction" });

export const countResponse = z.object({ count: z.int() }).meta({ id: "TransactionCount" });

export const deletedResponse = z.object({ deleted: z.int() }).meta({ id: "DeletedTransactions" });

export type CreateTransaction = z.infer<typeof createTransactionBody>;
export type UpdateTransaction = z.infer<typeof updateTransactionBody>;
export type Transaction = z.infer<typeof transactionSchema>;
export type Scope = z.infer<typeof scope>;
export type RepeatEvery = z.infer<typeof repeatEvery>;
