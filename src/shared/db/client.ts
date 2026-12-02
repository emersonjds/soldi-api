import { drizzle, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { Pool } from "pg";

export const createDatabase = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5000 });
  return { db: drizzle({ client: pool }), pool };
};

export type Database = ReturnType<typeof createDatabase>["db"];
/** The database or an open transaction: what sqlx's `&mut PgConnection` stands for. */
export type Executor = PgDatabase<NodePgQueryResultHKT>;
