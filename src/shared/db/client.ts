import { drizzle, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { Pool } from "pg";

export const createDatabase = (url: string) => {
  const pool = new Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15_000,
    lock_timeout: 5_000,
  });
  // Without a listener, node ends the process when the server drops a connection. pg reports one loss up to twice on
  // the client, and the pool repeats it when the client is idle.
  const ignoreRepeat = () => undefined;
  pool.on("connect", (client) => {
    client.once("error", () => console.error("database: a connection was lost"));
    client.on("error", ignoreRepeat);
  });
  pool.on("error", ignoreRepeat);
  return { db: drizzle({ client: pool }), pool };
};

export type Database = ReturnType<typeof createDatabase>["db"];
/** The database or an open transaction. */
export type Executor = PgDatabase<NodePgQueryResultHKT>;
