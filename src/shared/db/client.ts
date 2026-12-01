import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

export const createDatabase = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5000 });
  return { db: drizzle({ client: pool }), pool };
};

export type Database = ReturnType<typeof createDatabase>["db"];
