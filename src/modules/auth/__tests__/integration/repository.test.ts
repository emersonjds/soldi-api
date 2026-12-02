import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import { hashToken } from "../../domain.ts";
import {
  deleteAllSessions,
  deleteExpiredSessions,
  deleteOtherSessions,
  deletePasswordResets,
  deleteSession,
  deleteTrustedDevices,
  deviceIsTrusted,
  findByToken,
  findPasswordHash,
  findUser,
  findUserByEmail,
  insertSession,
  insertTrustedDevice,
  insertUser,
  markTourSeen,
  updateName,
  updatePasswordHash,
} from "../../repository.ts";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const inDays = (days: number): Date => new Date(Date.now() + days * ONE_DAY_MS);

describe("auth repository", () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.drop();
  });

  beforeEach(async () => {
    await testDatabase.db.execute(sql`TRUNCATE users CASCADE`);
  });

  const count = async (query: ReturnType<typeof sql>): Promise<number> => {
    const { rows } = await testDatabase.db.execute<{ count: number }>(query);
    return rows[0]?.count ?? -1;
  };

  it("email_lookup_ignores_case", async () => {
    const { db } = testDatabase;
    const user = await insertUser(db, "ana@example.com", "Ana", "hash");

    const found = await findUserByEmail(db, "ANA@Example.com");

    expect(found?.user).toEqual(user);
    expect(found?.passwordHash).toBe("hash");
    expect(await findUserByEmail(db, "bia@example.com")).toBeUndefined();
  });

  it("a_device_is_trusted_only_for_its_owners_email_and_twenty_per_user", async () => {
    const { db } = testDatabase;
    const ana = await insertUser(db, "ana@example.com", "Ana", "hash");
    const bia = await insertUser(db, "bia@example.com", "Bia", "hash");
    const biaDevice = Buffer.from("bia");
    await insertTrustedDevice(db, bia.id, biaDevice);
    for (let device = 0; device <= 20; device += 1) {
      await insertTrustedDevice(db, ana.id, Buffer.from([device]));
    }

    expect(await deviceIsTrusted(db, "ANA@example.com", Buffer.from([20]))).toBe(true);
    expect(await deviceIsTrusted(db, "ana@example.com", Buffer.from([1]))).toBe(true);
    expect(await deviceIsTrusted(db, "ana@example.com", Buffer.from([0]))).toBe(false);
    expect(await deviceIsTrusted(db, "ana@example.com", biaDevice)).toBe(false);
    expect(await deviceIsTrusted(db, "bia@example.com", Buffer.from([20]))).toBe(false);
    expect(await deviceIsTrusted(db, "nobody@example.com", biaDevice)).toBe(false);
    expect(await deviceIsTrusted(db, "bia@example.com", biaDevice)).toBe(true);
    await db.execute(
      sql`UPDATE trusted_devices SET created_at = now() - interval '180 days' WHERE token_hash = ${Buffer.from([1])}`,
    );
    expect(await deviceIsTrusted(db, "ana@example.com", Buffer.from([1]))).toBe(false);

    await deleteTrustedDevices(db, ana.id);
    expect(await deviceIsTrusted(db, "ana@example.com", Buffer.from([20]))).toBe(false);
    expect(await deviceIsTrusted(db, "bia@example.com", biaDevice)).toBe(true);
  });

  it("an_expired_session_finds_nobody_and_is_purged_at_sign_in", async () => {
    const { db } = testDatabase;
    const user = await insertUser(db, "ana@example.com", "Ana", "hash");
    await insertSession(db, user.id, Buffer.from("old"), inDays(-1));
    await insertSession(db, user.id, Buffer.from("new"), inDays(1));

    expect(await findByToken(db, Buffer.from("old"))).toBeUndefined();
    const current = await findByToken(db, Buffer.from("new"));
    expect(current?.id).toBe(user.id);

    await deleteExpiredSessions(db, user.id);
    expect(await count(sql`SELECT count(*)::int AS count FROM sessions`)).toBe(1);
  });

  it("a_stored_token_hash_is_the_sha256_postgres_computes", async () => {
    const { db } = testDatabase;
    const user = await insertUser(db, "ana@example.com", "Ana", "hash");
    const token = "4f1c0b9e3a7d2c5f8e6b1a0d9c3e7f2a5b8d1c4e7f0a3b6c9d2e5f8a1b4c7d0e";

    await insertSession(db, user.id, hashToken(token), inDays(30));

    const matching = sql`SELECT count(*)::int AS count FROM sessions WHERE token_hash = sha256(convert_to(${token}, 'UTF8'))`;
    expect(await count(matching)).toBe(1);
  });

  it("a_found_session_is_touched_only_when_last_seen_over_ten_minutes_ago", async () => {
    const { db } = testDatabase;
    const user = await insertUser(db, "ana@example.com", "Ana", "hash");
    await insertSession(db, user.id, Buffer.from("live"), inDays(1));
    const stale = sql`SELECT count(*)::int AS count FROM sessions WHERE last_seen_at < now() - interval '10 minutes'`;
    await db.execute(sql`UPDATE sessions SET last_seen_at = now() - interval '5 minutes'`);

    await findByToken(db, Buffer.from("live"));
    await db.execute(sql`UPDATE sessions SET last_seen_at = last_seen_at - interval '6 minutes'`);
    expect(await count(stale)).toBe(1);

    await findByToken(db, Buffer.from("live"));
    expect(await count(stale)).toBe(0);
  });

  it("account_queries_read_and_change_only_the_given_user", async () => {
    const { db } = testDatabase;
    const ana = await insertUser(db, "ana@example.com", "Ana", "hash");
    const bia = await insertUser(db, "bia@example.com", "Bia", "other");
    expect(ana).toEqual({
      id: ana.id,
      email: "ana@example.com",
      name: "Ana",
      onboarded: false,
      tour_seen: false,
      email_verified: false,
    });

    const tourSeenAt = async () => {
      const { rows } = await db.execute<{ seen: string | null }>(
        sql`SELECT tour_seen_at::text AS seen FROM users WHERE id = ${ana.id}`,
      );
      return rows[0]?.seen;
    };
    await markTourSeen(db, ana.id);
    const firstSeen = await tourSeenAt();
    await markTourSeen(db, ana.id);
    expect(firstSeen).not.toBeNull();
    expect(await tourSeenAt()).toBe(firstSeen);
    expect((await findUser(db, ana.id)).tour_seen).toBe(true);
    expect((await findUser(db, bia.id)).tour_seen).toBe(false);

    expect(await updateName(db, ana.id, "Ana Souza")).toEqual({ ...ana, name: "Ana Souza", tour_seen: true });
    expect((await findUser(db, bia.id)).name).toBe("Bia");

    expect(await findPasswordHash(db, ana.id)).toBe("hash");
    expect(await updatePasswordHash(db, ana.id, "stale", "new")).toBe(false);
    expect(await updatePasswordHash(db, ana.id, "hash", "new")).toBe(true);
    expect(await findPasswordHash(db, ana.id)).toBe("new");
    expect(await findPasswordHash(db, bia.id)).toBe("other");
    await db.execute(sql`UPDATE users SET password_hash = NULL WHERE id = ${bia.id}`);
    expect(await findPasswordHash(db, bia.id)).toBeNull();
    expect(await updatePasswordHash(db, bia.id, null, "set")).toBe(true);

    const missing = "00000000-0000-0000-0000-000000000000";
    await expect(findUser(db, missing)).rejects.toMatchObject({ problem: { status: 404 } });
    await expect(updateName(db, missing, "Nobody")).rejects.toMatchObject({ problem: { status: 404 } });
    await expect(findPasswordHash(db, missing)).rejects.toMatchObject({ problem: { status: 404 } });
  });

  it("session_deletes_keep_to_the_caller", async () => {
    const { db } = testDatabase;
    const ana = await insertUser(db, "ana@example.com", "Ana", "hash");
    const bia = await insertUser(db, "bia@example.com", "Bia", "hash");
    for (const token of ["a1", "a2", "a3"]) await insertSession(db, ana.id, Buffer.from(token), inDays(1));
    await insertSession(db, bia.id, Buffer.from("b1"), inDays(1));
    const sessionsOf = (userId: string) =>
      count(sql`SELECT count(*)::int AS count FROM sessions WHERE user_id = ${userId}`);
    const current = await findByToken(db, Buffer.from("a1"));
    const biaSession = await findByToken(db, Buffer.from("b1"));
    if (current === undefined || biaSession === undefined) throw new Error("sessions were not found");

    await deleteSession(db, { id: ana.id, sessionId: biaSession.sessionId });
    expect(await sessionsOf(bia.id)).toBe(1);
    await deleteOtherSessions(db, current);
    expect(await sessionsOf(ana.id)).toBe(1);
    expect(await findByToken(db, Buffer.from("a1"))).toEqual(current);
    await deleteSession(db, current);
    expect(await sessionsOf(ana.id)).toBe(0);
    await deleteAllSessions(db, bia.id);
    expect(await sessionsOf(bia.id)).toBe(0);

    await db.execute(sql`INSERT INTO password_resets (user_id, token_hash) VALUES (${ana.id}, ${Buffer.from("ra")})`);
    await db.execute(sql`INSERT INTO password_resets (user_id, token_hash) VALUES (${bia.id}, ${Buffer.from("rb")})`);
    await deletePasswordResets(db, ana.id);
    expect(await count(sql`SELECT count(*)::int AS count FROM password_resets`)).toBe(1);
  });
});
