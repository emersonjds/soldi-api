import { z } from "zod";

import { isPlannableDate, PLANNABLE_DATE } from "../../shared/today/today.ts";

export const updateConsentBody = z
  .strictObject({
    granted: z.boolean(),
    policy_version: z.string().meta({ format: "date" }).refine(isPlannableDate, { message: PLANNABLE_DATE }),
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
