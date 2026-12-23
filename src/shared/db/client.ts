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
  // Without a listener, node ends the process when the server drops an idle connection.
  pool.on("error", () => console.error("database: an idle connection was lost"));
  return { db: drizzle({ client: pool }), pool };
};

export type Database = ReturnType<typeof createDatabase>["db"];
/** The database or an open transaction. */
export type Executor = PgDatabase<NodePgQueryResultHKT>;
