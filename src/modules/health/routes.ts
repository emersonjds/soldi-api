import { sql } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import type { Database } from "../../shared/db/client.ts";
import { healthResponse } from "./schemas.ts";

type HealthOptions = { db: Database; version: string };

export const healthRoutes: FastifyPluginAsyncZod<HealthOptions> = async (app, { db, version }) => {
  app.get("/api/health", { schema: { response: { 200: healthResponse } } }, async () => {
    await db.execute(sql`SELECT 1`);
    return { status: "ok", version };
  });
};
