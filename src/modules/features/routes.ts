import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { signedIn } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { ownerOnly } from "../../shared/features/features.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { featureParams, featureSwitchResponse, updateFeatureBody } from "./schemas.ts";
import { listSwitches, updateSwitch } from "./service.ts";

type FeaturesOptions = { db: Database; limiter: Limiter; ownerId: string | undefined };

export const featuresRoutes: FastifyPluginAsyncZod<FeaturesOptions> = async (app, { db, limiter, ownerId }) => {
  const onRequest = [signedIn(db, limiter), ownerOnly(ownerId)];

  app.get(
    "/api/admin/features",
    {
      onRequest,
      schema: {
        response: {
          200: z.array(featureSwitchResponse),
          401: problemResponse,
          404: problemResponse,
          429: problemResponse,
        },
      },
    },
    () => listSwitches(db),
  );

  app.put(
    "/api/admin/features/:feature",
    {
      onRequest,
      schema: {
        params: featureParams,
        body: updateFeatureBody,
        response: {
          200: featureSwitchResponse,
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => updateSwitch(db, request.params.feature, request.body),
  );
};
