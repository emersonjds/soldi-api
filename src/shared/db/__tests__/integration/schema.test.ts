import { pushSchema } from "drizzle-kit/api";
import { eq, getTableName, is, type SQL, sql } from "drizzle-orm";
import { PgDialect, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import type { Database } from "../../client.ts";
import * as schema from "../../schema.ts";

const tables = Object.values(schema).filter((value) => is(value, PgTable));
const dialect = new PgDialect();

// drizzle-kit 0.31.11 pushSchema drops query params (its `db.query` wrapper ignores `params`),
// so the composite primary key lookup (`$1::regnamespace`, `$2`) fails; push one table at a time and bind them here.
// It also reads the columns of a constraint in no order, which PostgreSQL 18 answers differently from 17.
const withPatchedQueries = (db: Database, tableName: string): Database =>
  new Proxy(db, {
    get: (target, property, receiver) =>
      property === "execute"
        ? (query: SQL) =>
            target.execute(
              sql.raw(
                dialect
                  .sqlToQuery(query)
                  .sql.replace("$1", "'public'")
                  .replace("$2", `'${tableName}'`)
                  .replace(/(constraint_column_usage AS ccu[^;]*);/, "$1 ORDER BY c.ordinal_position;"),
              ),
            )
        : Reflect.get(target, property, receiver),
  });

// Pushing any other table, pushSchema lists the sequence behind this `bigserial` as one to drop.
const SERIAL_SEQUENCE_DROP = 'DROP SEQUENCE "public"."feature_changes_id_seq";';

describe("pulled schema", () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.drop();
  });

  it("matches the database built by the vendored migrations", { timeout: 60_000 }, async () => {
    const databaseTables = await testDatabase.db.execute<{ table_name: string }>(
      sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const statements: string[] = [];
    for (const table of tables) {
      const tableName = getTableName(table);
      const { statementsToExecute } = await pushSchema(
        { table },
        withPatchedQueries(testDatabase.db, tableName),
        ["public"],
        [tableName],
      );
      statements.push(...statementsToExecute.filter((statement) => statement !== SERIAL_SEQUENCE_DROP));
    }

    expect(tables.map((table) => getTableName(table)).sort()).toEqual(databaseTables.rows.map((row) => row.table_name));
    expect(statements).toEqual([]);
  });

  it("keeps money columns as strings", () => {
    expectTypeOf<(typeof schema.settings.$inferSelect)["openingBalance"]>().toEqualTypeOf<string>();
  });

  it("has citext so users.email compares case-insensitively", async () => {
    const extensions = await testDatabase.db.execute(sql`SELECT extname FROM pg_extension WHERE extname = 'citext'`);
    await testDatabase.db.insert(schema.users).values({ email: "A@x.com", name: "Ana" });

    const found = await testDatabase.db.select().from(schema.users).where(eq(schema.users.email, "a@x.com"));

    expect(extensions.rows).toHaveLength(1);
    expect(found.map((user) => user.email)).toEqual(["A@x.com"]);
  });

  it("records a consent for the research purpose only", async () => {
    const { db } = testDatabase;
    const [user] = await db.insert(schema.users).values({ email: "consent@x.com", name: "Ana" }).returning();
    const record = (purpose: string) =>
      db.execute(sql`
        INSERT INTO consent_events (user_id, purpose, granted, policy_version)
        VALUES (${user?.id}, ${purpose}, true, '2026-12-23')`);

    expect((await record("research")).rowCount).toBe(1);
    await expect(record("marketing")).rejects.toMatchObject({ cause: { constraint: "consent_events_purpose_check" } });
  });

  it("holds_one_research_result_per_month_for_a_known_audience", async () => {
    const store = (month: string, audience: string) =>
      testDatabase.db.execute(sql`
        INSERT INTO research_results (month, audience, categories) VALUES (${month}, ${audience}, '[]')`);

    expect((await store("2026-11-01", "public")).rowCount).toBe(1);
    await expect(store("2026-11-01", "customer-base")).rejects.toMatchObject({
      cause: { constraint: "research_results_pkey" },
    });
    await expect(store("2026-10-02", "public")).rejects.toMatchObject({
      cause: { constraint: "research_results_month_check" },
    });
    await expect(store("2026-10-01", "partner")).rejects.toMatchObject({
      cause: { constraint: "research_results_audience_check" },
    });
  });
});
