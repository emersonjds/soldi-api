import { z } from "zod";

import { isDecimal } from "../../shared/money/money.ts";
import { isCalendarDate } from "../../shared/today/today.ts";
import type { userResponse } from "../auth/schemas.ts";
import { createBillBody } from "../bills/schemas.ts";
import { currency } from "../settings/schemas.ts";

/** `rust_decimal::serde::str`: a decimal string; a JSON number is refused. */
const decimal = z.string().refine(isDecimal, { message: "must be a decimal string" });

const dateInput = z.string().meta({ format: "date" }).refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" });

/** The contract's `maxItems` is documented only: the service refuses more than 50 bills with Rust's field and message. */
export const onboardingBody = z.strictObject({
  opening_balance: decimal,
  opening_date: dateInput,
  currency: currency.nullish(),
  bills: z.array(createBillBody).meta({ maxItems: 50 }).optional(),
});

export type Onboarding = z.infer<typeof onboardingBody>;
export type User = z.infer<typeof userResponse>;
