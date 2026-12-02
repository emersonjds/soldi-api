import { z } from "zod";

import { isDecimal } from "../../shared/money/money.ts";
import { isCalendarDate } from "../../shared/today/today.ts";

export const categoryKind = z.enum(["income", "bill", "daily"]);

const uuid = z.string().meta({ format: "uuid" });

/**
 * A hyphenated UUID, the form every client sends (`uuid` also parses the simple, braced and URN forms), lowercased as
 * PostgreSQL returns it, so ids compare as `Uuid` values do.
 */
const uuidInput = uuid
  .refine((text) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text), {
    message: "must be a UUID",
  })
  .transform((text) => text.toLowerCase());

/** `rust_decimal::serde::str_option`: a decimal string; a JSON number is refused. */
const decimal = z.string().refine(isDecimal, { message: "must be a decimal string" });

const calendarDate = z.string().meta({ format: "date" });

const dateInput = calendarDate.refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" });

export const listQuery = z.object({
  include_system: z
    .stringbool({ truthy: ["true"], falsy: ["false"] })
    .meta({ type: "boolean" })
    .optional(),
});

export const idParams = z.object({ id: uuidInput });

export const createCategoryBody = z.strictObject({
  name: z.string(),
  kind: categoryKind,
  icon: z.string().nullish(),
  color: z.string().nullish(),
  parent_id: uuidInput.nullish(),
  target: decimal.nullish(),
  deadline: dateInput.nullish(),
  note: z.string().nullish(),
});

/** `null` on `name`, `kind`, `icon` or `color` means absent; on the other four it clears the field. */
export const updateCategoryBody = z.strictObject({
  name: z.string().nullish(),
  kind: categoryKind.nullish(),
  icon: z.string().nullish(),
  color: z.string().nullish(),
  parent_id: uuidInput.nullish(),
  target: decimal.nullish(),
  deadline: dateInput.nullish(),
  note: z.string().nullish(),
});

const categorySchema = z.object({
  id: uuid,
  name: z.string(),
  kind: categoryKind,
  icon: z.string(),
  color: z.string(),
  parent_id: uuid.nullable(),
  is_savings: z.boolean(),
  is_card_group: z.boolean(),
  target: z.string().nullable(),
  deadline: calendarDate.nullable(),
});

/** utoipa leaves the `Option` fields out of `required`; they are always sent, `null` when unset. */
export const categoryResponse = categorySchema.partial({ parent_id: true, target: true, deadline: true });

export const pinsBody = z.strictObject({ category_ids: z.array(uuidInput) });

export const pinsResponse = z.object({ category_ids: z.array(uuid) });

export type CategoryKind = z.infer<typeof categoryKind>;
export type Category = z.infer<typeof categorySchema>;
export type CreateCategory = z.infer<typeof createCategoryBody>;
export type UpdateCategory = z.infer<typeof updateCategoryBody>;
export type CategoryPins = z.infer<typeof pinsResponse>;
