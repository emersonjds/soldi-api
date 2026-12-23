import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { transactionResponse } from "../transactions/schemas.ts";
import { cofrinhoParams, cofrinhosResponse, listQuery, movementsQuery, withdrawBody } from "./schemas.ts";
import { listCofrinhos, listMovements, withdraw } from "./service.ts";

type CofrinhosOptions = { db: Database; limiter: Limiter };

export const cofrinhosRoutes: FastifyPluginAsyncZod<CofrinhosOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/cofrinhos",
    {
      onRequest,
      schema: {
        querystring: listQuery,
        response: { 200: cofrinhosResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    (request) => listCofrinhos(db, userOf(request).id, request.query.month),
  );

  app.post(
    "/api/cofrinhos/:category_id/withdraw",
    {
      onRequest,
      schema: {
        params: cofrinhoParams,
        body: withdrawBody,
        response: {
          201: transactionResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) =>
      reply.code(201).send(await withdraw(db, userOf(request).id, request.params.category_id, request.body)),
  );

  app.get(
    "/api/cofrinhos/:category_id/movements",
    {
      onRequest,
      schema: {
        params: cofrinhoParams,
        querystring: movementsQuery,
        response: {
          200: z.array(transactionResponse),
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => listMovements(db, userOf(request).id, request.params.category_id, request.query.limit ?? 50),
  );
};
