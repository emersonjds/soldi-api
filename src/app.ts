import Fastify, { type FastifyInstance } from "fastify";

import { healthRoutes } from "./modules/health/routes.ts";
import type { Database } from "./shared/db/client.ts";

type AppOptions = { db: Database; version: string };

export const buildApp = ({ db, version }: AppOptions): FastifyInstance => {
  const app = Fastify();
  app.register(healthRoutes, { db, version });
  return app;
};
