import type { Database, Executor } from "../../shared/db/client.ts";
import * as repository from "./repository.ts";
import type { Consents, UpdateConsent } from "./schemas.ts";

export const getConsents = async (db: Executor, userId: string): Promise<Consents> => {
  const decision = await repository.findDecision(db, userId, "research");
  return {
    research: {
      granted: decision?.granted ?? false,
      policy_version: decision?.policyVersion ?? null,
      decided_at: decision?.createdAt.toISOString() ?? null,
    },
  };
};

export const updateResearchConsent = (db: Database, userId: string, input: UpdateConsent): Promise<Consents> =>
  db.transaction(async (transaction) => {
    await repository.lockDecisions(transaction, userId);
    const current = await repository.findDecision(transaction, userId, "research");
    if (current?.granted !== input.granted || current.policyVersion !== input.policy_version) {
      await repository.insertDecision(transaction, userId, "research", input);
    }
    return getConsents(transaction, userId);
  });
