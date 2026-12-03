import { z } from "zod";

import { createBillBody } from "../bills/schemas.ts";
import { currency, dateInput, decimal } from "../settings/schemas.ts";

export type { User } from "../auth/schemas.ts";

/** The contract's `maxItems` is documented only: the service refuses more than 50 bills with Rust's field and message. */
export const onboardingBody = z
  .strictObject({
    opening_balance: decimal,
    opening_date: dateInput,
    currency: currency.nullish(),
    bills: z.array(createBillBody).meta({ maxItems: 50 }).optional(),
  })
  .meta({ id: "Onboarding" });

export type Onboarding = z.infer<typeof onboardingBody>;
