import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { ignoreBody, signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import {
  countResponse,
  createTransactionBody,
  deletedResponse,
  idParams,
  listQuery,
  periodQuery,
  scopeQuery,
  transactionResponse,
  updateTransactionBody,
} from "./schemas.ts";
import {
  countTransactions,
  createTransaction,
  deletePeriod,
  deleteTransaction,
  listTransactions,
  updateTransaction,
} from "./service.ts";

type TransactionsOptions = { db: Database; limiter: Limiter };

export const transactionsRoutes: FastifyPluginAsyncZod<TransactionsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/transactions",
    {
      onRequest,
      schema: {
        querystring: listQuery,
        response: {
          200: z.array(transactionResponse),
          400: problemResponse,
          401: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => listTransactions(db, userOf(request).id, request.query.month, request.query.category_id ?? null),
  );

  app.post(
    "/api/transactions",
    {
      onRequest,
      schema: {
        body: createTransactionBody,
        response: {
          201: transactionResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) => reply.code(201).send(await createTransaction(db, userOf(request).id, request.body)),
  );

  app.delete(
    "/api/transactions",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        querystring: periodQuery,
        response: {
          200: deletedResponse,
          400: problemResponse,
          401: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request) => ({ deleted: await deletePeriod(db, userOf(request).id, request.query.period) }),
  );

  app.get(
    "/api/transactions/count",
    {
      onRequest,
      schema: {
        querystring: periodQuery,
        response: { 200: countResponse, 400: problemResponse, 401: problemResponse, 429: problemResponse },
      },
    },
    async (request) => ({ count: await countTransactions(db, userOf(request).id, request.query.period) }),
  );

  app.patch(
    "/api/transactions/:id",
    {
      onRequest,
      schema: {
        params: idParams,
        querystring: scopeQuery,
        body: updateTransactionBody,
        response: {
          200: transactionResponse,
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) =>
      updateTransaction(db, userOf(request).id, request.params.id, request.query.scope ?? "this", request.body),
  );

  app.delete(
    "/api/transactions/:id",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        params: idParams,
        querystring: scopeQuery,
        response: {
          204: z.null(),
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) => {
      await deleteTransaction(db, userOf(request).id, request.params.id, request.query.scope ?? "this");
      return reply.code(204).send(null);
    },
  );
};
