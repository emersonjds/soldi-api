import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { migrateDatabase } from "../../migrate.ts";

const serverUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";
const drizzleFolder = join(import.meta.dirname, "../../../../../drizzle");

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

// The Rust server's path: each sqlx file in its own transaction, one `_sqlx_migrations` row per file.
const replaySqlxMigrations = async (url: string, recordedRows: number) => {
  const baseline = await readFile(join(drizzleFolder, "0000_baseline.sql"), "utf8");
  const files = baseline.split("--> statement-breakpoint\n");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`CREATE TABLE _sqlx_migrations (
      version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
      success BOOLEAN NOT NULL, checksum BYTEA NOT NULL, execution_time BIGINT NOT NULL)`);
    for (const [index, file] of files.entries()) {
      await client.query("BEGIN");
      await client.query(file);
      if (index < recordedRows) {
        await client.query(
          "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES ($1, $2, true, sha384(convert_to($3, 'UTF8')), 1)",
          [index + 1, `migration ${index + 1}`, file],
        );
      }
      await client.query("COMMIT");
    }
    return files.length;
  } finally {
    await client.end();
  }
};

const publicColumns = (url: string) =>
  query<{ columns: string }>(
    url,
    `SELECT string_agg(table_name || '.' || column_name || ':' || data_type || ':' || coalesce(column_default, ''), ',' ORDER BY table_name, column_name) AS columns
       FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> '_sqlx_migrations'`,
  );

const publicTableCount = async (url: string) =>
  (
    await query<{ count: number }>(
      url,
      "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_sqlx_migrations'",
    )
  )[0]?.count;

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

describe("migrateDatabase", () => {
  it("builds an empty database to the same schema as one the sqlx migrations built", async () => {
    const freshUrl = await createEmptyDatabase();
    const sqlxUrl = await createEmptyDatabase();
    expect(await replaySqlxMigrations(sqlxUrl, 35)).toBe(35);

    await migrateDatabase(freshUrl);
    await migrateDatabase(sqlxUrl);

    expect(await publicColumns(freshUrl)).toEqual(await publicColumns(sqlxUrl));
    expect(await publicTableCount(freshUrl)).toBe(await publicTableCount(sqlxUrl));
    expect(await drizzleMigrations(freshUrl)).toEqual(await expectedMigrations());
  });

  it("marks the baseline as applied on a database the sqlx migrations built, without running it", async () => {
    const url = await createEmptyDatabase();
    await replaySqlxMigrations(url, 35);
    await query(url, "INSERT INTO users (email, name) VALUES ('kept@soldi.test', 'Kept')");

    await migrateDatabase(url);
    await migrateDatabase(url);

    expect(await drizzleMigrations(url)).toEqual(await expectedMigrations());
    expect(await query(url, "SELECT email FROM users")).toEqual([{ email: "kept@soldi.test" }]);
    expect(await query(url, "SELECT count(*)::int AS count FROM _sqlx_migrations")).toEqual([{ count: 35 }]);
  });

  it("adds only the later migrations to a database that already records the baseline", async () => {
    const url = await createEmptyDatabase();
    await replaySqlxMigrations(url, 35);
    const [baseline] = await expectedMigrations();
    await query(url, "CREATE SCHEMA drizzle");
    await query(
      url,
      "CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)",
    );
    await query(url, "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)", [
      baseline?.hash,
      baseline?.created_at,
    ]);
    const before = await publicColumns(url);

    await migrateDatabase(url);

    expect(await drizzleMigrations(url)).toEqual(await expectedMigrations());
    await query(url, "DROP TABLE consent_events");
    expect(await publicColumns(url)).toEqual(before);
  });

  it("refuses a database whose _sqlx_migrations does not hold all 35 rows, changing nothing", async () => {
    const url = await createEmptyDatabase();
    await replaySqlxMigrations(url, 34);

    await expect(migrateDatabase(url)).rejects.toThrow("_sqlx_migrations has 34 rows, expected 35");

    expect(await query(url, "SELECT to_regnamespace('drizzle') AS schema")).toEqual([{ schema: null }]);
  });

  it("does not count a failed sqlx migration as applied", async () => {
    const url = await createEmptyDatabase();
    await replaySqlxMigrations(url, 35);
    await query(url, "UPDATE _sqlx_migrations SET success = false WHERE version = 35");

    await expect(migrateDatabase(url)).rejects.toThrow("_sqlx_migrations has 34 rows, expected 35");
  });

  it("ignores _sqlx_migrations once the baseline is recorded", async () => {
    const url = await createEmptyDatabase();
    await replaySqlxMigrations(url, 35);
    await migrateDatabase(url);
    await query(
      url,
      "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (36, 'late', true, '\\x00', 1)",
    );

    await migrateDatabase(url);

    expect(await drizzleMigrations(url)).toEqual(await expectedMigrations());
  });
});
