import fastifyCompress from "@fastify/compress";
import Fastify, { type FastifyServerOptions } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { authRoutes } from "./modules/auth/routes.ts";
import { billsRoutes } from "./modules/bills/routes.ts";
import { categoriesRoutes } from "./modules/categories/routes.ts";
import { cofrinhosRoutes } from "./modules/cofrinhos/routes.ts";
import { consentsRoutes } from "./modules/consents/routes.ts";
import { featuresRoutes } from "./modules/features/routes.ts";
import { healthRoutes } from "./modules/health/routes.ts";
import { monthsRoutes } from "./modules/months/routes.ts";
import { onboardingRoutes } from "./modules/onboarding/routes.ts";
import { reportsRoutes } from "./modules/reports/routes.ts";
import { settingsRoutes } from "./modules/settings/routes.ts";
import { statsRoutes } from "./modules/stats/routes.ts";
import { transactionsRoutes } from "./modules/transactions/routes.ts";
import { decorateCurrentUser, rejectCrossSiteWrites } from "./shared/auth/auth.ts";
import type { Database } from "./shared/db/client.ts";
import { JSON_SUFFIX, redirectWww, requireJsonContentType } from "./shared/http/extract.ts";
import { setSecurityHeaders } from "./shared/http/headers.ts";
import { registerOpenApi } from "./shared/http/openapi.ts";
import { registerProblemHandlers } from "./shared/http/problem.ts";
import { registerFallbacks } from "./shared/http/routing.ts";
import { createLimiter } from "./shared/limits/limits.ts";
import type { Mailer } from "./shared/mail/mail.ts";

type AppOptions = {
  db: Database;
  version: string;
  logger?: FastifyServerOptions["logger"];
  mailer?: Mailer;
  publicUrl?: string;
  ownerId?: string | undefined;
};

export const buildApp = async ({
  db,
  version,
  logger = false,
  mailer = { kind: "log" },
  publicUrl = "http://localhost:8080",
  ownerId,
}: AppOptions) => {
  const app = Fastify({
    logger,
    disableRequestLogging: true,
    bodyLimit: 2 * 1024 * 1024,
    handlerTimeout: 30_000,
    requestTimeout: 30_000,
  });
  // Awaited: it compresses only routes declared after it loads.
  await app.register(fastifyCompress, { threshold: 32 });
  registerProblemHandlers(app);
  app.addHook("onRequest", redirectWww);
  app.addHook("onRequest", rejectCrossSiteWrites);
  registerFallbacks(app);
  app.addHook("onSend", setSecurityHeaders);
  app.addHook("preValidation", requireJsonContentType);
  app.removeContentTypeParser("text/plain");
  app.addContentTypeParser(JSON_SUFFIX, { parseAs: "string" }, app.getDefaultJsonParser("error", "error"));
  registerOpenApi(app, version);
  decorateCurrentUser(app);
  const limiter = createLimiter();
  const zodApp = app.withTypeProvider<ZodTypeProvider>();
  zodApp.register(healthRoutes, { db, version });
  zodApp.register(statsRoutes, { db });
  zodApp.register(authRoutes, { db, limiter, mailer, publicUrl, ownerId });
  zodApp.register(consentsRoutes, { db, limiter });
  zodApp.register(settingsRoutes, { db, limiter });
  zodApp.register(categoriesRoutes, { db, limiter });
  zodApp.register(transactionsRoutes, { db, limiter });
  zodApp.register(billsRoutes, { db, limiter });
  zodApp.register(monthsRoutes, { db, limiter });
  zodApp.register(cofrinhosRoutes, { db, limiter });
  zodApp.register(onboardingRoutes, { db, limiter, ownerId });
  zodApp.register(reportsRoutes, { db, limiter });
  zodApp.register(featuresRoutes, { db, limiter, ownerId });
  return zodApp;
};
