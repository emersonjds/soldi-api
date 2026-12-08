import { Client } from "pg";

import { migrateDatabase } from "../src/shared/db/migrate.ts";

export const createMigratedDatabase = async (serverUrl: string, name: string): Promise<string> => {
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${name}`;
  await migrateDatabase(databaseUrl.href);
  return databaseUrl.href;
};

if (process.argv[1] === import.meta.filename) {
  await createMigratedDatabase(
    process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi",
    "soldi_template",
  );
}
