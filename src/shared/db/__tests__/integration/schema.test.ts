import { pushSchema } from "drizzle-kit/api";
import { eq, getTableName, is, type SQL, sql } from "drizzle-orm";
import { PgDialect, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import type { Database } from "../../client.ts";
import * as schema from "../../schema.ts";

const tables = Object.values(schema).filter((value) => is(value, PgTable));
const dialect = new PgDialect();

// ponytail: drizzle-kit 0.31.11 pushSchema drops query params (its `db.query` wrapper ignores `params`),
// so the composite primary key lookup (`$1::regnamespace`, `$2`) fails; push one table at a time and bind them here.
const withBoundTableParams = (db: Database, tableName: string): Database =>
  new Proxy(db, {
    get: (target, property, receiver) =>
      property === "execute"
        ? (query: SQL) =>
            target.execute(
              sql.raw(dialect.sqlToQuery(query).sql.replace("$1", "'public'").replace("$2", `'${tableName}'`)),
            )
        : Reflect.get(target, property, receiver),
  });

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
        withBoundTableParams(testDatabase.db, tableName),
        ["public"],
        [tableName],
      );
      statements.push(...statementsToExecute);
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
});
