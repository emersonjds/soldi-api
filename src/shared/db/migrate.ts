import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const migrationsFolder = join(import.meta.dirname, "../../../drizzle");
const sqlxMigrationCount = 35;
// Any constant shared by every deploy: overlapping pre-deploys wait for each other instead of both migrating.
const migrationLockKey = 224;

const isPresent = async (client: Client, relation: string) =>
  (await client.query<{ present: boolean }>("SELECT to_regclass($1) IS NOT NULL AS present", [relation])).rows[0]
    ?.present === true;

// A database the Rust server built already has the baseline: record it the way drizzle-orm's `migrate()` would.
const adoptSqlxDatabase = async (client: Client) => {
  if (!(await isPresent(client, "public._sqlx_migrations"))) return;
  if (
    (await isPresent(client, "drizzle.__drizzle_migrations")) &&
    (await client.query("SELECT 1 FROM drizzle.__drizzle_migrations LIMIT 1")).rowCount
  ) {
    return;
  }
  const [sqlx] = (
    await client.query<{ count: number }>("SELECT count(*)::int AS count FROM _sqlx_migrations WHERE success")
  ).rows;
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
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  // Without a listener, node prints the error of a lost connection; the query in flight rejects with it too.
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("SET lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockKey]);
    await adoptSqlxDatabase(client);
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.end();
  }
};
