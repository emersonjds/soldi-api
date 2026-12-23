import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { consentsResponse, updateConsentBody } from "./schemas.ts";
import { getConsents, updateResearchConsent } from "./service.ts";

type ConsentsOptions = { db: Database; limiter: Limiter };

export const consentsRoutes: FastifyPluginAsyncZod<ConsentsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/me/consents",
    { onRequest, schema: { response: { 200: consentsResponse, 401: problemResponse, 429: problemResponse } } },
    (request) => getConsents(db, userOf(request).id),
  );

  app.put(
    "/api/me/consents/research",
    {
      onRequest,
      schema: {
        body: updateConsentBody,
        response: { 200: consentsResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    (request) => updateResearchConsent(db, userOf(request).id, request.body),
  );
};
