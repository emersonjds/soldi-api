import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import {
  cardFaturaResponse,
  faturaParams,
  forecastResponse,
  monthParams,
  monthRangeQuery,
  monthRangeResponse,
  monthViewResponse,
  updateMonthNoteBody,
} from "./schemas.ts";
import { getFatura, getForecast, getMonth, getMonthRange, setNote } from "./service.ts";

type MonthsOptions = { db: Database; limiter: Limiter };

export const monthsRoutes: FastifyPluginAsyncZod<MonthsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/months",
    {
      onRequest,
      schema: {
        querystring: monthRangeQuery,
        response: {
          200: monthRangeResponse,
          400: problemResponse,
          401: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => getMonthRange(db, userOf(request).id, request.query.from, request.query.to),
  );

  app.get(
    "/api/months/:month",
    {
      onRequest,
      schema: {
        params: monthParams,
        response: { 200: monthViewResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    (request) => getMonth(db, userOf(request).id, request.params.month),
  );

  app.get(
    "/api/months/:month/faturas/:card_id",
    {
      onRequest,
      schema: {
        params: faturaParams,
        response: {
          200: cardFaturaResponse,
          400: problemResponse,
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => getFatura(db, userOf(request).id, request.params.month, request.params.card_id),
  );

  app.get(
    "/api/forecast",
    { onRequest, schema: { response: { 200: forecastResponse, 401: problemResponse, 429: problemResponse } } },
    (request) => getForecast(db, userOf(request).id),
  );

  app.put(
    "/api/months/:month/note",
    {
      onRequest,
      schema: {
        params: monthParams,
        body: updateMonthNoteBody,
        response: { 204: z.null(), 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    async (request, reply) => {
      await setNote(db, userOf(request).id, request.params.month, request.body);
      return reply.code(204).send(null);
    },
  );
};
