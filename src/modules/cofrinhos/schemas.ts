import { z } from "zod";

import { uuid, uuidInput } from "../../shared/uuid/uuid.ts";
import { calendarDate, dateInput, decimal, repeatEvery } from "../transactions/schemas.ts";

export const listQuery = z.object({ month: z.string().optional() });

export const cofrinhoParams = z.object({ category_id: uuidInput });

/** Digits with an optional sign; the 1..200 range is the service's 422. */
export const movementsQuery = z.object({
  limit: z
    .preprocess(
      (value) => (typeof value === "string" && /^[+-]?\d+$/.test(value) ? Number(value) : value),
      z.int().meta({ minimum: 1, maximum: 200 }),
    )
    .optional(),
});

export const withdrawBody = z
  .strictObject({
    date: dateInput,
    amount: decimal,
    note: z.string().nullish(),
  })
  .meta({ id: "Withdraw" });

const nextContribution = z
  .object({
    amount: z.string(),
    day: z.int().meta({ minimum: 1, maximum: 31 }),
    every: repeatEvery,
    date: calendarDate,
    until: calendarDate.nullable(),
  })
  .meta({ id: "NextContribution" });

const cofrinhoSchema = z.object({
  category_id: uuid,
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  target: z.string().nullable(),
  deadline: calendarDate.nullable(),
  note: z.string().nullable(),
  balance: z.string(),
  progress_pct: z.string().nullable(),
  done: z.boolean(),
  overdue: z.boolean(),
  monthly_suggestion: z.string().nullable(),
  parent: z.boolean(),
  next_contribution: nextContribution.nullable(),
});

const cofrinhosSchema = z.object({
  total_saved: z.string(),
  saved_this_month: z.string(),
  items: z.array(cofrinhoSchema),
});

/** The contract leaves these fields out of `required`; they are always sent, `null` when unset. */
export const cofrinhosResponse = cofrinhosSchema
  .extend({
    items: z.array(
      cofrinhoSchema
        .partial({
          target: true,
          deadline: true,
          note: true,
          progress_pct: true,
          monthly_suggestion: true,
          next_contribution: true,
        })
        .meta({ id: "Cofrinho" }),
    ),
  })
  .meta({ id: "Cofrinhos" });

export type Withdraw = z.infer<typeof withdrawBody>;
export type NextContribution = z.infer<typeof nextContribution>;
export type Cofrinho = z.infer<typeof cofrinhoSchema>;
export type Cofrinhos = z.infer<typeof cofrinhosSchema>;
