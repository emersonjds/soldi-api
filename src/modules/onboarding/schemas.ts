import { z } from "zod";

import { createBillBody } from "../bills/schemas.ts";
import { currency, dateInput, decimal } from "../settings/schemas.ts";

export type { Account } from "../auth/schemas.ts";

/** The contract's `maxItems` is documented only: the service refuses more than 50 bills. */
export const onboardingBody = z
  .strictObject({
    opening_balance: decimal,
    opening_date: dateInput,
    currency: currency.nullish(),
    bills: z.array(createBillBody).meta({ maxItems: 50 }).optional(),
  })
  .meta({ id: "Onboarding" });

export type Onboarding = z.infer<typeof onboardingBody>;
