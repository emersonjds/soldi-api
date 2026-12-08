import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const migrationsFolder = join(import.meta.dirname, "../../../drizzle");
const sqlxMigrationCount = 35;

// A database the Rust server built already has the baseline: record it the way drizzle-orm's `migrate()` would.
const adoptSqlxDatabase = async (client: Client) => {
  const [sqlxTable] = (
    await client.query<{ present: boolean }>("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL AS present")
  ).rows;
  if (!sqlxTable?.present) return;
  const [sqlx] = (await client.query<{ count: number }>("SELECT count(*)::int AS count FROM _sqlx_migrations")).rows;
  if (sqlx?.count !== sqlxMigrationCount) {
    throw new Error(`_sqlx_migrations has ${sqlx?.count} rows, expected ${sqlxMigrationCount}; nothing migrated`);
  }
  const [baseline] = readMigrationFiles({ migrationsFolder });
  if (!baseline) throw new Error(`no baseline migration in ${migrationsFolder}`);
  await client.query("CREATE SCHEMA IF NOT EXISTS drizzle");
  await client.query(
    "CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)",
  );
  await client.query(
    "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations)",
    [baseline.hash, baseline.folderMillis],
  );
};

export const migrateDatabase = async (databaseUrl: string) => {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await adoptSqlxDatabase(client);
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.end();
  }
};
