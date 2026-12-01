import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { healthRoutes } from "./modules/health/routes.ts";
import type { Database } from "./shared/db/client.ts";
import { registerOpenApi } from "./shared/http/openapi.ts";

type AppOptions = { db: Database; version: string };

export const buildApp = ({ db, version }: AppOptions) => {
  const app = Fastify();
  registerOpenApi(app, version);
  const zodApp = app.withTypeProvider<ZodTypeProvider>();
  zodApp.register(healthRoutes, { db, version });
  return zodApp;
};
