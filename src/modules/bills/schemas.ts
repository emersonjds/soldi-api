import { z } from "zod";

import { isDecimal } from "../../shared/money/money.ts";
import { isCalendarDate } from "../../shared/today/today.ts";
import { uuid, uuidInput } from "../../shared/uuid/uuid.ts";

/** `rust_decimal::serde::str`: a decimal string; a JSON number is refused. */
const decimal = z.string().refine(isDecimal, { message: "must be a decimal string" });

const calendarDate = z.string().meta({ format: "date" });

const dateInput = calendarDate.refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" });

/** The contract's bounds, documented only: the domain refuses out-of-range values with Rust's fields and messages. */
const day = z.int().meta({ minimum: 1, maximum: 31 });

const parcelas = z.int().meta({ minimum: 2, maximum: 60 });

export const createBillBody = z
  .strictObject({
    name: z.string(),
    amount: decimal.nullish(),
    due_day: day,
    category_id: uuidInput.nullish(),
    closing_day: day.nullish(),
    installments: parcelas.nullish(),
    last_month: dateInput.nullish(),
    variable: z.boolean().optional(),
  })
  .meta({ id: "CreateBill" });

/** Absent fields stay; `null` on `installments` and `last_month` together drops the plan (D46). */
export const updateBillBody = z
  .strictObject({
    name: z.string().nullish(),
    amount: decimal.nullish(),
    due_day: day.nullish(),
    category_id: uuidInput.nullish(),
    closing_day: day.nullish(),
    installments: parcelas.nullish(),
    last_month: dateInput.nullish(),
    active: z.boolean().nullish(),
    variable: z.boolean().nullish(),
  })
  .meta({ id: "UpdateBill" });

export const payBillBody = z.strictObject({ date: dateInput, amount: decimal.nullish() }).meta({ id: "PayBill" });

export const setBillMonthBody = z
  .strictObject({ amount: decimal.nullish(), skipped: z.boolean() })
  .meta({ id: "SetBillMonth" });

export const listQuery = z.object({
  include_inactive: z
    .stringbool({ truthy: ["true"], falsy: ["false"] })
    .meta({ type: "boolean" })
    .optional(),
});

export const createQuery = z.object({ transaction_id: uuidInput.optional() });

export const payQuery = z.object({ month: z.string().optional() });

export const monthQuery = z.object({ month: z.string() });

export const idParams = z.object({ id: uuidInput });

export const monthParams = z.object({ id: uuidInput, month: z.string() });

const billSchema = z.object({
  id: uuid,
  category_id: uuid,
  name: z.string(),
  amount: z.string().nullable(),
  due_day: z.int(),
  active: z.boolean(),
  closing_day: z.int().nullable(),
  last_month: calendarDate.nullable(),
  installments: z.int().nullable(),
  variable: z.boolean(),
});

/** utoipa leaves the `Option` fields out of `required`; they are always sent, `null` when unset. */
export const billResponse = billSchema
  .partial({
    amount: true,
    closing_day: true,
    last_month: true,
    installments: true,
  })
  .meta({ id: "Bill" });

export type CreateBill = z.infer<typeof createBillBody>;
export type UpdateBill = z.infer<typeof updateBillBody>;
export type PayBill = z.infer<typeof payBillBody>;
export type SetBillMonth = z.infer<typeof setBillMonthBody>;
export type Bill = z.infer<typeof billSchema>;
