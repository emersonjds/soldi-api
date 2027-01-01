import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";

import { migrateDatabase } from "../../migrate.ts";

const serverUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";
const drizzleFolder = join(import.meta.dirname, "../../../../../drizzle");
const migrateCommand = join(import.meta.dirname, "../../../../migrate.ts");

const query = async <Row extends object>(url: string, statement: string, values: unknown[] = []) => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<Row>(statement, values)).rows;
  } finally {
    await client.end();
  }
};

// Dropped by the global teardown: each DROP DATABASE forces a checkpoint that stalls the other files' hooks.
const createEmptyDatabase = async () => {
  const name = `soldi_migrate_${randomUUID().replaceAll("-", "")}`;
  await query(serverUrl, `CREATE DATABASE "${name}"`);
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${name}`;
  return databaseUrl.href;
};

const publicColumns = (url: string) =>
  query<{ columns: string }>(
    url,
    `SELECT string_agg(table_name || '.' || column_name || ':' || data_type || ':' || coalesce(column_default, ''), ',' ORDER BY table_name, column_name) AS columns
       FROM information_schema.columns WHERE table_schema = 'public'`,
  );

const drizzleMigrations = (url: string) =>
  query<{ hash: string; created_at: string }>(
    url,
    "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id",
  );

const expectedMigrations = async () => {
  const journal: { entries: { when: number; tag: string }[] } = JSON.parse(
    await readFile(join(drizzleFolder, "meta/_journal.json"), "utf8"),
  );
  return Promise.all(
    journal.entries.map(async ({ when, tag }) => ({
      hash: createHash("sha256")
        .update(await readFile(join(drizzleFolder, `${tag}.sql`)))
        .digest("hex"),
      created_at: String(when),
    })),
  );
};

/** Applies the first `count` migrations and records them, as an earlier release left the database. */
const migrateFirst = async (url: string, count: number) => {
  const names = (await readdir(drizzleFolder)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names.slice(0, count)) await query(url, await readFile(join(drizzleFolder, name), "utf8"));
  await query(url, "CREATE SCHEMA drizzle");
  await query(
    url,
    "CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)",
  );
  for (const { hash, created_at } of (await expectedMigrations()).slice(0, count)) {
    await query(url, "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [hash, created_at]);
  }
};

const runMigrateCommand = (env: Record<string, string>) =>
  new Promise<{ exitCode: number | null; output: string }>((resolve) => {
    const child = execFile(process.execPath, [migrateCommand], { env }, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode, output: stdout + stderr });
    });
  });

describe("the migrate command", () => {
  it("prints the code of a failed migration, never the value its error quotes", async () => {
    const url = await createEmptyDatabase();
    await query(
      url,
      `CREATE FUNCTION refuse_table() RETURNS event_trigger LANGUAGE plpgsql
         AS $$ BEGIN PERFORM ('ana' || '@soldi.test')::int; END $$`,
    );
    await query(url, "CREATE EVENT TRIGGER refuse_table ON ddl_command_end EXECUTE FUNCTION refuse_table()");
    await expect(migrateDatabase(url)).rejects.toMatchObject({
      cause: { message: 'invalid input syntax for type integer: "ana@soldi.test"' },
    });

    const { exitCode, output } = await runMigrateCommand({ DATABASE_URL: url });

    expect(exitCode).toBe(1);
    expect(output).not.toContain("ana@soldi.test");
    expect(JSON.parse(output)).toEqual({ level: "error", msg: "migration failed", cause: { code: "22P02" } });
  });

  it("names the missing and invalid variables without their values", async () => {
    const { exitCode, output } = await runMigrateCommand({ PORT: "hunter2" });

    expect(exitCode).toBe(1);
    expect(output).not.toContain("hunter2");
    expect(JSON.parse(output)).toEqual({
      level: "error",
      msg: "migration failed",
      cause: { variables: ["DATABASE_URL", "PORT"] },
    });
  });

  it("keeps the password of a malformed database URL out of its output", async () => {
    const { exitCode, output } = await runMigrateCommand({ DATABASE_URL: "postgres://soldi:hunter2@host:port/soldi" });

    expect(exitCode).toBe(1);
    expect(output).not.toContain("hunter2");
    expect(JSON.parse(output)).toMatchObject({ msg: "migration failed", cause: { code: "ERR_INVALID_URL" } });
  });

  it("ends at once when the database URL has no password", async () => {
    const url = new URL(serverUrl);
    url.password = "";

    const { exitCode, output } = await runMigrateCommand({ DATABASE_URL: url.href });

    expect(exitCode).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ level: "error", msg: "migration failed" });
  });

  it("gives up on a server that accepts the connection and never answers", async () => {
    const silentServer = createServer((socket) => socket.on("error", () => undefined));
    await new Promise<void>((resolve) => silentServer.listen(0, "127.0.0.1", resolve));
    const address = silentServer.address();
    const port = typeof address === "object" ? address?.port : undefined;
    try {
      const { exitCode } = await runMigrateCommand({ DATABASE_URL: `postgres://soldi:soldi@127.0.0.1:${port}/soldi` });

      expect(exitCode).toBe(1);
    } finally {
      silentServer.close();
    }
  }, 10_000);

  it("answers a connection lost halfway with the same single line", async () => {
    const url = await createEmptyDatabase();
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock(224)");
      const run = runMigrateCommand({ DATABASE_URL: url });
      await vi.waitFor(
        async () => {
          const { rowCount } = await holder.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          expect(rowCount).toBe(1);
        },
        { timeout: 4_000 },
      );

      const { exitCode, output } = await run;

      expect(exitCode).toBe(1);
      expect(JSON.parse(output)).toMatchObject({ level: "error", msg: "migration failed" });
    } finally {
      await holder.end();
    }
  });
});

describe("migrateDatabase", () => {
  it("builds an empty database once, and a second run changes nothing", async () => {
    const url = await createEmptyDatabase();

    await migrateDatabase(url);
    await query(url, "INSERT INTO users (email, name) VALUES ('kept@soldi.test', 'Kept')");
    await migrateDatabase(url);

    expect(await drizzleMigrations(url)).toEqual(await expectedMigrations());
    expect(await query(url, "SELECT email FROM users")).toEqual([{ email: "kept@soldi.test" }]);
  });

  it("adds only the later migrations to a database that already records the baseline", async () => {
    const url = await createEmptyDatabase();
    await migrateFirst(url, 1);
    const before = await publicColumns(url);

    await migrateDatabase(url);

    expect(await drizzleMigrations(url)).toEqual(await expectedMigrations());
    await query(url, "DROP TABLE consent_events, research_results, feature_changes, owner_account");
    await query(url, "ALTER TABLE transactions DROP COLUMN bill_month, DROP COLUMN series_grown_through");
    await query(url, "ALTER TABLE recurring_bills DROP COLUMN credit_limit, DROP COLUMN network");
    expect(await publicColumns(url)).toEqual(before);
  });

  it("sol290_keeps_a_stored_payment_in_its_dates_month_and_lets_one_day_pay_two_months", async () => {
    const url = await createEmptyDatabase();
    await migrateFirst(url, 3);
    const bill = await query<{ id: string }>(
      url,
      `WITH owner AS (INSERT INTO users (email, name) VALUES ('ana@soldi.test', 'Ana') RETURNING id),
            category AS (INSERT INTO categories (user_id, name, kind, icon, color)
                         SELECT id, 'Luz', 'bill', 'home', 'cat-6' FROM owner RETURNING id, user_id)
       INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day)
       SELECT user_id, id, 'Luz', 100, 28 FROM category RETURNING id`,
    );
    const pay = (date: string, columns = "", values = "") =>
      query(
        url,
        `INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id${columns})
         SELECT user_id, $2::date, 100, 'bill', category_id, id${values} FROM recurring_bills WHERE id = $1`,
        [bill[0]?.id, date],
      );
    const payments = "SELECT id, date::text, amount, updated_at FROM transactions ORDER BY date";
    await pay("2026-12-28");
    const before = await query(url, payments);

    await migrateDatabase(url);

    expect(await query(url, payments)).toEqual(before);
    await expect(pay("2026-12-30")).rejects.toMatchObject({ code: "23505" });
    await expect(pay("2027-01-04", ", bill_month", ", '2026-12-01'")).rejects.toMatchObject({ code: "23505" });
    await expect(pay("2026-12-30", ", bill_month", ", '2027-01-02'")).rejects.toMatchObject({ code: "23514" });
    await pay("2026-12-28", ", bill_month", ", '2027-01-01'");
    expect(await query(url, payments)).toHaveLength(2);
  });

  it("sol297_keeps_stored_cards_takes_the_previous_versions_writes_and_refuses_a_bad_limit", async () => {
    const url = await createEmptyDatabase();
    await migrateFirst(url, 6);
    const category = await query<{ id: string; user_id: string }>(
      url,
      `WITH owner AS (INSERT INTO users (email, name) VALUES ('ana@soldi.test', 'Ana') RETURNING id)
       INSERT INTO categories (user_id, name, kind, icon, color)
       SELECT id, 'Luz', 'bill', 'home', 'cat-6' FROM owner RETURNING id, user_id`,
    );
    const add = (name: string, amount: number | null, closingDay: number | null) =>
      query(
        url,
        `INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, closing_day)
         VALUES ($1, $2, $3, $4, 10, $5)`,
        [category[0]?.user_id, category[0]?.id, name, amount, closingDay],
      );
    const limit = (name: string, value: string) =>
      query(url, "UPDATE recurring_bills SET credit_limit = $2 WHERE name = $1", [name, value]);
    await add("Porto", null, 3);

    await migrateDatabase(url);
    await add("C6", null, 5);
    await add("Luz", 100, null);

    await limit("Porto", "0.01");
    await expect(limit("C6", "0")).rejects.toMatchObject({ code: "23514" });
    await expect(limit("Luz", "100")).rejects.toMatchObject({ code: "23514" });
    expect(await query(url, "SELECT name, credit_limit FROM recurring_bills ORDER BY name")).toEqual([
      { name: "C6", credit_limit: null },
      { name: "Luz", credit_limit: null },
      { name: "Porto", credit_limit: "0.01" },
    ]);
  });

  it("sol310_keeps_stored_cards_takes_the_previous_versions_writes_and_refuses_a_bad_network", async () => {
    const url = await createEmptyDatabase();
    await migrateFirst(url, 8);
    const category = await query<{ id: string; user_id: string }>(
      url,
      `WITH owner AS (INSERT INTO users (email, name) VALUES ('ana@soldi.test', 'Ana') RETURNING id)
       INSERT INTO categories (user_id, name, kind, icon, color)
       SELECT id, 'Luz', 'bill', 'home', 'cat-6' FROM owner RETURNING id, user_id`,
    );
    const add = (name: string, amount: number | null, closingDay: number | null) =>
      query(
        url,
        `INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, closing_day)
         VALUES ($1, $2, $3, $4, 10, $5)`,
        [category[0]?.user_id, category[0]?.id, name, amount, closingDay],
      );
    const network = (name: string, value: string) =>
      query(url, "UPDATE recurring_bills SET network = $2 WHERE name = $1", [name, value]);
    await add("Visa Porto", null, 3);

    await migrateDatabase(url);
    await add("C6", null, 5);
    await add("Luz", 100, null);

    const stored = "SELECT name, network FROM recurring_bills ORDER BY name";
    expect(await query(url, stored)).toEqual([
      { name: "C6", network: null },
      { name: "Luz", network: null },
      { name: "Visa Porto", network: null },
    ]);
    for (const value of ["visa", "mastercard", "elo", "amex", "hipercard"]) await network("C6", value);
    await expect(network("C6", "diners")).rejects.toMatchObject({
      code: "23514",
      constraint: "recurring_bills_network_check",
    });
    await expect(network("Luz", "visa")).rejects.toMatchObject({
      code: "23514",
      constraint: "recurring_bills_network_card",
    });
  });
});
