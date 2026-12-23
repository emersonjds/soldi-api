import { z } from "zod";

import { isCalendarDate } from "../../shared/today/today.ts";

export const updateConsentBody = z
  .strictObject({
    granted: z.boolean(),
    policy_version: z
      .string()
      .meta({ format: "date" })
      .refine(isCalendarDate, { message: "must be a YYYY-MM-DD date" }),
  })
  .meta({ id: "UpdateConsent" });

const consent = z
  .object({
    granted: z.boolean(),
    policy_version: z.string().meta({ format: "date" }).nullable(),
    decided_at: z.string().meta({ format: "date-time" }).nullable(),
  })
  .meta({ id: "Consent" });

export const consentsResponse = z.object({ research: consent }).meta({ id: "Consents" });

export type Consents = z.infer<typeof consentsResponse>;
export type UpdateConsent = z.infer<typeof updateConsentBody>;
