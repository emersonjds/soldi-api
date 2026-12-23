import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { settingsResponse, suggestionResponse, updateSettingsBody } from "./schemas.ts";
import { getSettings, suggestion, updateSettings } from "./service.ts";

type SettingsOptions = { db: Database; limiter: Limiter };

export const settingsRoutes: FastifyPluginAsyncZod<SettingsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/settings",
    { onRequest, schema: { response: { 200: settingsResponse, 401: problemResponse, 429: problemResponse } } },
    (request) => getSettings(db, userOf(request).id),
  );

  app.patch(
    "/api/settings",
    {
      onRequest,
      schema: {
        body: updateSettingsBody,
        response: { 200: settingsResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    (request) => updateSettings(db, userOf(request).id, request.body),
  );

  app.get(
    "/api/settings/daily-estimate-suggestion",
    { onRequest, schema: { response: { 200: suggestionResponse, 401: problemResponse, 429: problemResponse } } },
    (request) => suggestion(db, userOf(request).id),
  );
};
