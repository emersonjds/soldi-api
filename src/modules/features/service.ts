import { sql } from "drizzle-orm";

import type { Database, Executor } from "../../shared/db/client.ts";
import { featureChanges } from "../../shared/db/schema.ts";
import { FEATURES, type Feature, type FeatureChange, latestChanges } from "../../shared/features/features.ts";
import { expectRow } from "../../shared/http/problem.ts";
import type { FeatureSwitch, UpdateFeature } from "./schemas.ts";

const switchOf = (feature: Feature, change: FeatureChange | undefined): FeatureSwitch => ({
  feature,
  state: change?.state ?? "off",
  changed_at: change?.changedAt.toISOString() ?? null,
});

export const listSwitches = async (db: Executor): Promise<FeatureSwitch[]> => {
  const changes = await latestChanges(db);
  return FEATURES.map((feature) => switchOf(feature, changes.get(feature)));
};

/** One row per change: the lock keeps two equal requests at once from writing it twice. */
export const updateSwitch = (db: Database, feature: Feature, { state }: UpdateFeature): Promise<FeatureSwitch> =>
  db.transaction(async (transaction) => {
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(hashtext('feature_changes'))`);
    const current = switchOf(feature, (await latestChanges(transaction)).get(feature));
    if (current.state === state) return current;
    return switchOf(
      feature,
      expectRow(await transaction.insert(featureChanges).values({ feature, state }).returning()),
    );
  });
