import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { ignoreBody, signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { transactionResponse } from "../transactions/schemas.ts";
import {
  billResponse,
  createBillBody,
  createQuery,
  idParams,
  listQuery,
  monthParams,
  monthQuery,
  payBillBody,
  payQuery,
  setBillMonthBody,
  updateBillBody,
} from "./schemas.ts";
import {
  archiveBill,
  createBill,
  listBills,
  payBill,
  restoreBillMonth,
  setBillMonth,
  unpayBill,
  updateBill,
} from "./service.ts";

type BillsOptions = { db: Database; limiter: Limiter };

export const billsRoutes: FastifyPluginAsyncZod<BillsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/bills",
    {
      onRequest,
      schema: {
        querystring: listQuery,
        response: { 200: z.array(billResponse), 400: problemResponse, 401: problemResponse, 429: problemResponse },
      },
    },
    (request) => listBills(db, userOf(request).id, request.query.include_inactive ?? false),
  );

  app.post(
    "/api/bills",
    {
      onRequest,
      schema: {
        querystring: createQuery,
        body: createBillBody,
        response: {
          201: billResponse,
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) =>
      reply.code(201).send(await createBill(db, userOf(request).id, request.body, request.query.transaction_id)),
  );

  app.patch(
    "/api/bills/:id",
    {
      onRequest,
      schema: {
        params: idParams,
        body: updateBillBody,
        response: {
          200: billResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => updateBill(db, userOf(request).id, request.params.id, request.body),
  );

  app.delete(
    "/api/bills/:id",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        params: idParams,
        response: { 204: z.null(), 401: problemResponse, 404: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      await archiveBill(db, userOf(request).id, request.params.id);
      return reply.code(204).send(null);
    },
  );

  app.post(
    "/api/bills/:id/pay",
    {
      onRequest,
      schema: {
        params: idParams,
        querystring: payQuery,
        body: payBillBody,
        response: {
          201: transactionResponse,
          401: problemResponse,
          404: problemResponse,
          409: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) =>
      reply.code(201).send(await payBill(db, userOf(request).id, request.params.id, request.query.month, request.body)),
  );

  app.delete(
    "/api/bills/:id/pay",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        params: idParams,
        querystring: monthQuery,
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
      await unpayBill(db, userOf(request).id, request.params.id, request.query.month);
      return reply.code(204).send(null);
    },
  );

  app.put(
    "/api/bills/:id/months/:month",
    {
      onRequest,
      schema: {
        params: monthParams,
        body: setBillMonthBody,
        response: {
          204: z.null(),
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          409: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) => {
      await setBillMonth(db, userOf(request).id, request.params.id, request.params.month, request.body);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    "/api/bills/:id/months/:month",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        params: monthParams,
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
      await restoreBillMonth(db, userOf(request).id, request.params.id, request.params.month);
      return reply.code(204).send(null);
    },
  );
};
