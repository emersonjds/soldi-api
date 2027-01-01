import { sql } from "drizzle-orm";
import type { InjectOptions } from "fastify";
import { describe, expect, it } from "vitest";

import { PASSWORD, type Session, useApp } from "../../../../../test/harness.ts";
import type { Database } from "../../../../shared/db/client.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import { deleteUser, findPasswordHash } from "../../repository.ts";

const { db, send, anotherUser } = useApp();

const deleteRequest = (user: Session, password: string, extra: Record<string, unknown> = {}): InjectOptions => ({
  method: "DELETE",
  url: "/api/me",
  headers: user.cookie === undefined ? {} : { cookie: user.cookie },
  payload: { password, ...extra },
});

const deleteAccount = (user: Session, password: string) => send(deleteRequest(user, password));

const idOf = async (user: Session): Promise<string> => String((await user.get("/api/auth/me")).body.id);

const fillAccount = async (database: Database, userId: string, email: string) => {
  const today = todaySaoPaulo();
  await database.execute(sql`
    WITH feira AS (
      INSERT INTO categories (user_id, name, kind, icon, color, parent_id)
      SELECT user_id, 'Feira', 'daily', icon, color, id FROM categories
      WHERE user_id = ${userId} AND name = 'Alimentação' AND parent_id IS NULL
      RETURNING id
    )
    INSERT INTO transactions (user_id, date, amount, kind, category_id)
    SELECT ${userId}, ${today}::date, 30, 'daily', id FROM feira`);
  await database.execute(sql`
    WITH bill AS (
      INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day)
      SELECT user_id, id, 'Aluguel', 2000, 5 FROM categories WHERE user_id = ${userId} AND name = 'Aluguel'
      RETURNING id
    )
    INSERT INTO bill_months (user_id, bill_id, month, skipped) SELECT ${userId}, id, '2027-01-01', true FROM bill`);
  await database.execute(sql`INSERT INTO month_notes (user_id, month, note) VALUES (${userId}, '2026-06-01', '13º')`);
  await database.execute(sql`
    INSERT INTO password_resets (user_id, token_hash) VALUES (${userId}, sha256(convert_to(${email}, 'UTF8')))`);
  await database.execute(sql`
    INSERT INTO trusted_devices (user_id, token_hash) VALUES (${userId}, sha256(convert_to('device ' || ${email}, 'UTF8')))`);
  await database.execute(sql`
    INSERT INTO email_verifications (user_id, token_hash)
    VALUES (${userId}, sha256(convert_to('verify ' || ${email}, 'UTF8')))`);
  await database.execute(sql`
    INSERT INTO consent_events (user_id, purpose, granted, policy_version)
    VALUES (${userId}, 'research', true, '2026-12-23')`);
};

/** Checked: published aggregates (SOL-283), menu switches, and the owner's account id alone (SOL-301). */
const WITHOUT_USER_DATA = ["research_results", "feature_changes", "owner_account"];

const rowsOf = async (database: Database, userId: string): Promise<[string, number][]> => {
  const { rows: withUserId } = await database.execute<{ table_name: string }>(sql`
    SELECT table_name::text FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY table_name`);
  const { rows: all } = await database.execute<{ table_name: string }>(sql`
    SELECT table_name::text FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      AND table_name <> 'users' AND table_name NOT IN ${WITHOUT_USER_DATA} ORDER BY table_name`);
  const tables = withUserId.map((row) => row.table_name);
  expect(
    all.map((row) => row.table_name),
    "a table without user_id must be checked for user data",
  ).toEqual(tables);
  const counts: [string, number][] = [];
  for (const table of [...tables, "users"]) {
    const column = table === "users" ? "id" : "user_id";
    const { rows } = await database.execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${userId}`,
    );
    counts.push([table, rows[0]?.count ?? -1]);
  }
  return counts;
};

describe("DELETE /api/me", () => {
  it("deleting_a_full_account_leaves_no_row_of_it_and_spares_others", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const [anaId, biaId] = [await idOf(ana), await idOf(bia)];
    await fillAccount(db(), anaId, "ana@example.com");
    await fillAccount(db(), biaId, "bia@example.com");
    const before = await rowsOf(db(), anaId);
    expect(
      before.every(([, count]) => count > 0),
      JSON.stringify(before),
    ).toBe(true);
    const biaBefore = await rowsOf(db(), biaId);

    const response = await deleteAccount(ana, PASSWORD);

    expect(response.statusCode).toBe(204);
    const cleared = String(response.headers["set-cookie"]);
    expect(cleared.startsWith("soldi_session=;")).toBe(true);
    expect(cleared).toContain("Max-Age=0");
    const after = await rowsOf(db(), anaId);
    expect(
      after.every(([, count]) => count === 0),
      JSON.stringify(after),
    ).toBe(true);
    expect(await rowsOf(db(), biaId)).toEqual(biaBefore);
    expect((await ana.get("/api/auth/me")).status).toBe(401);
    expect((await bia.get("/api/auth/me")).status).toBe(200);
  });

  it("the_same_email_can_sign_up_again_after_deletion", async () => {
    const ana = await anotherUser("ana@example.com");
    const oldId = await idOf(ana);

    expect((await deleteAccount(ana, PASSWORD)).statusCode).toBe(204);

    const again = await anotherUser("ana@example.com");
    expect(await idOf(again)).not.toBe(oldId);
  });

  it("a_wrong_password_deletes_nothing_and_keeps_the_session", async () => {
    const ana = await anotherUser("ana@example.com");
    const anaId = await idOf(ana);
    const before = await rowsOf(db(), anaId);

    const response = await deleteAccount(ana, "wrong horse");

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ type: "urn:soldi:error:wrong-password" });
    expect(await rowsOf(db(), anaId)).toEqual(before);
    expect((await ana.get("/api/auth/me")).status).toBe(200);
  });

  it("the_eleventh_attempt_is_limited_with_the_password_change_budget", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const change = { current_password: "wrong horse", new_password: "battery staple" };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await ana.post("/api/me/password", change)).status, String(attempt)).toBe(422);
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await deleteAccount(ana, "wrong horse")).statusCode, String(attempt)).toBe(422);
    }

    const response = await deleteAccount(ana, PASSWORD);
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ type: "urn:soldi:error:rate-limited" });
    expect((await ana.get("/api/auth/me")).status).toBe(200);
    expect((await deleteAccount(bia, "wrong horse")).statusCode).toBe(422);
  });

  it("deleting_needs_a_session", async () => {
    const response = await send({ method: "DELETE", url: "/api/me", payload: { password: PASSWORD } });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ type: "urn:soldi:error:unauthorized" });
  });

  it("deleting_from_another_origin_is_forbidden", async () => {
    const ana = await anotherUser("ana@example.com");
    const request = deleteRequest(ana, PASSWORD);

    const response = await send({
      ...request,
      headers: { ...request.headers, origin: "https://evil.example", host: "soldi.app" },
    });

    expect(response.statusCode).toBe(403);
    expect((await ana.get("/api/auth/me")).status).toBe(200);
  });

  it("an_unknown_field_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");

    expect((await send(deleteRequest(ana, PASSWORD, { confirm: "EXCLUIR" }))).statusCode).toBe(422);
    expect((await ana.get("/api/auth/me")).status).toBe(200);
  });

  it("a_hash_changed_since_the_check_deletes_nothing", async () => {
    const ana = await anotherUser("ana@example.com");
    const anaId = await idOf(ana);
    const stale = await findPasswordHash(db(), anaId);
    await db().execute(sql`UPDATE users SET password_hash = 'changed elsewhere' WHERE id = ${anaId}`);

    expect(await deleteUser(db(), anaId, stale)).toBe(false);
    const { rows } = await db().execute<{ count: number }>(
      sql`SELECT count(*)::int AS count FROM users WHERE id = ${anaId}`,
    );
    expect(rows[0]?.count).toBe(1);
  });
});
