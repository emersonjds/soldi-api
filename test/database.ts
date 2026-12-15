import { randomUUID } from "node:crypto";
import { Client } from "pg";

import { createDatabase } from "../src/shared/db/client.ts";

const serverUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";

const runAdmin = async (statement: string) => {
  const admin = new Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(statement);
  } finally {
    await admin.end();
  }
};

export const createTestDatabase = async () => {
  const name = `soldi_test_${randomUUID().replaceAll("-", "")}`;
  await runAdmin(`CREATE DATABASE "${name}" TEMPLATE soldi_template`);
  const databaseUrl = new URL(serverUrl);
  databaseUrl.pathname = `/${name}`;
  const { db, pool } = createDatabase(databaseUrl.href);
  /** Closes the pool only: the global teardown drops every test database, since each DROP DATABASE forces a checkpoint that stalls the other files' hooks. */
  const drop = async () => {
    if (!pool.ended) await pool.end();
  };
  return { db, pool, drop };
};
