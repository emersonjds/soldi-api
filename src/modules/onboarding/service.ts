import type { Database } from "../../shared/db/client.ts";
import { AppError } from "../../shared/http/problem.ts";
import { insertAll } from "../bills/service.ts";
import { applySettings } from "../settings/service.ts";
import * as repository from "./repository.ts";
import type { Onboarding, User } from "./schemas.ts";

/** Opening balance, first bills and `onboarded_at`, all or nothing. */
export const completeOnboarding = async (db: Database, userId: string, input: Onboarding): Promise<User> => {
  const bills = input.bills ?? [];
  if (bills.length > 50) throw AppError.invalid("bills", "must have at most 50 bills");
  return db.transaction(async (transaction) => {
    const onboarded = await repository.markOnboarded(transaction, userId);
    if (onboarded === undefined) throw AppError.conflict("already-onboarded", "Onboarding is already done.");
    await applySettings(transaction, userId, {
      opening_balance: input.opening_balance,
      opening_date: input.opening_date,
      currency: input.currency,
    });
    await insertAll(transaction, userId, bills);
    return onboarded;
  });
};
