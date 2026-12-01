import { sql } from "drizzle-orm";
import type { FastifyPluginAsync } from "fastify";

import type { Database } from "../../shared/db/client.ts";

type HealthOptions = { db: Database; version: string };

export const healthRoutes: FastifyPluginAsync<HealthOptions> = async (app, { db, version }) => {
  app.get("/api/health", async () => {
    await db.execute(sql`SELECT 1`);
    return { status: "ok", version };
  });
};
