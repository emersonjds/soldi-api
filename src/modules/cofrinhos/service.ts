import type { Executor } from "../../shared/db/client.ts";
import { lockEntries } from "../../shared/db/locks.ts";
import * as domain from "./domain.ts";
import * as repository from "./repository.ts";

/**
 * D58: each cofrinho's lowest day from `opening`, read under the caller's settings lock (B6), so a write checked
 * against it runs alone. The Rust server reads `opening` itself; the caller passes it here, holding the same lock.
 * ponytail: reads every cofrinho of the user; per-id filter if one user's cofrinho days outgrow a query.
 */
export const lowestDays = async (
  db: Executor,
  userId: string,
  opening: string,
  today: string,
): Promise<domain.LowestDays> => {
  const days = new Map<string, [string, string][]>();
  for (const { cofrinho, date, amount } of await repository.cofrinhoDays(db, userId, opening, today)) {
    const rows = days.get(cofrinho) ?? [];
    rows.push([date, amount]);
    days.set(cofrinho, rows);
  }
  return new Map([...days].map(([id, rows]) => [id, domain.lowest(rows, opening, today)]));
};

/** D58 (B3, B5): after a write, against `lowestDays` taken before it in the same transaction. */
export const checkNeverNegative = async (
  db: Executor,
  userId: string,
  opening: string,
  today: string,
  before: domain.LowestDays,
): Promise<void> => domain.checkNeverNegative(before, await lowestDays(db, userId, opening, today));

export { checkResgateDate } from "./domain.ts";

/** D57: an empty cofrinho no conta fixa saves into loses its deposits and resgates, under the entry lock. */
export const eraseMovements = async (
  db: Executor,
  userId: string,
  id: string,
  opening: string,
  today: string,
): Promise<void> => {
  await lockEntries(db, userId);
  domain.checkEmpty(await repository.balance(db, userId, id, opening, today));
  domain.checkNoBill(await repository.hasBill(db, userId, id));
  await repository.deleteMovements(db, userId, id);
};
