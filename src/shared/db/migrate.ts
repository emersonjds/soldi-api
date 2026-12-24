import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const migrationsFolder = join(import.meta.dirname, "../../../drizzle");
// Any constant shared by every deploy: overlapping pre-deploys wait for each other instead of both migrating.
const migrationLockKey = 224;

export const migrateDatabase = async (databaseUrl: string) => {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  // Without a listener, node prints the error of a lost connection; the query in flight rejects with it too.
  client.on("error", () => undefined);
  await client.connect();
  try {
    await client.query("SET lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockKey]);
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.end();
  }
};
