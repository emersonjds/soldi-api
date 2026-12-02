import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { userResponse } from "../auth/schemas.ts";
import { onboardingBody } from "./schemas.ts";
import { completeOnboarding } from "./service.ts";

type OnboardingOptions = { db: Database; limiter: Limiter };

export const onboardingRoutes: FastifyPluginAsyncZod<OnboardingOptions> = async (app, { db, limiter }) => {
  app.post(
    "/api/onboarding",
    {
      onRequest: signedIn(db, limiter),
      schema: {
        body: onboardingBody,
        response: {
          200: userResponse,
          401: problemResponse,
          409: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => completeOnboarding(db, userOf(request).id, request.body),
  );
};
