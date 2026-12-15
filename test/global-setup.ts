import { Client } from "pg";

import { createMigratedDatabase } from "../db/migrate.ts";

const serverUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";

export const setup = async () => {
  await createMigratedDatabase(serverUrl, "soldi_template");
};

export const teardown = async () => {
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    const { rows } = await admin.query<{ name: string }>(
      "SELECT datname AS name FROM pg_database WHERE datname LIKE 'soldi\\_migrate\\_%' OR datname LIKE 'soldi\\_test\\_%'",
    );
    for (const { name } of rows) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  } finally {
    await admin.end();
  }
};
