import { z } from "zod";

import { featureChanges } from "../../shared/db/schema.ts";
import { FEATURES } from "../../shared/features/features.ts";

export const feature = z.enum(FEATURES).meta({ id: "Feature" });
const featureState = z.enum(featureChanges.state.enumValues).meta({ id: "FeatureState" });

export const featureParams = z.object({ feature });

export const updateFeatureBody = z.strictObject({ state: featureState }).meta({ id: "UpdateFeature" });

export const featureSwitchResponse = z
  .object({ feature, state: featureState, changed_at: z.string().meta({ format: "date-time" }).nullable() })
  .meta({ id: "FeatureSwitch" });

export type FeatureSwitch = z.infer<typeof featureSwitchResponse>;
export type UpdateFeature = z.infer<typeof updateFeatureBody>;
