import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";

const migrationsDir = join(import.meta.dirname, "migrations");

const withClient = async (url: string, work: (client: Client) => Promise<void>) => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
};

export const createMigratedDatabase = async (serverUrl: string, name: string): Promise<string> => {
  await withClient(serverUrl, async (admin) => {
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${name}"`);
  });
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${name}`;
  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();
  await withClient(databaseUrl.href, async (client) => {
    for (const file of files) {
      const migration = await readFile(join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(migration);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${file} failed`, { cause: error });
      }
    }
  });
  return databaseUrl.href;
};

if (process.argv[1] === import.meta.filename) {
  await createMigratedDatabase(
    process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi",
    "soldi_template",
  );
}
