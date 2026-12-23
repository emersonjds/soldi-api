import { sql } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import { toAppError } from "../../../http/problem.ts";
import { migrateDatabase } from "../../migrate.ts";

describe("database pool", () => {
  let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await createTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.drop();
  });

  it("a_connection_gives_up_on_a_statement_after_15_seconds_and_on_a_lock_after_5", async () => {
    const { rows } = await testDatabase.db.execute(
      sql`SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock`,
    );

    expect(rows).toEqual([{ statement: "15s", lock: "5s" }]);
  });

  it("migrations_run_with_no_statement_timeout", async () => {
    const query = vi.spyOn(Client.prototype, "query");
    const connect = vi.spyOn(Client.prototype, "connect");
    try {
      await migrateDatabase(String(testDatabase.pool.options.connectionString));

      const [migrator] = connect.mock.contexts;
      expect(migrator).toBeInstanceOf(Client);
      expect(migrator).toMatchObject({ connectionParameters: { statement_timeout: false } });
      expect(query.mock.calls.map(([statement]) => String(statement)).join()).not.toContain("statement_timeout");
    } finally {
      query.mockRestore();
      connect.mockRestore();
    }
  });

  it("a_lost_idle_connection_logs_one_fixed_line_and_the_pool_goes_on", async () => {
    const { db, pool } = testDatabase;
    const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
    try {
      await db.execute(sql`SELECT 1`);

      pool.emit("error", new Error("terminating connection for ana@example.com"), new Client());

      expect(logged.mock.calls).toEqual([["database: an idle connection was lost"]]);
      expect((await db.execute(sql`SELECT 1 AS one`)).rows).toEqual([{ one: 1 }]);
    } finally {
      logged.mockRestore();
    }
  });

  it("a_lock_that_times_out_is_busy", async () => {
    const { db } = testDatabase;
    const holder = await db.$client.connect();
    try {
      await holder.query("SELECT pg_advisory_lock(1)");

      const error = await db
        .transaction(async (transaction) => {
          await transaction.execute(sql`SET LOCAL lock_timeout = '10ms'`);
          await transaction.execute(sql`SELECT pg_advisory_xact_lock(1)`);
        })
        .catch(toAppError);

      expect(error).toMatchObject({ problem: { status: 503, type: "urn:soldi:error:busy" } });
    } finally {
      await holder.query("SELECT pg_advisory_unlock(1)");
      holder.release();
    }
  });
});
