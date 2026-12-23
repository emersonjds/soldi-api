import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

import { ignoreBody, signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import {
  categoryResponse,
  createCategoryBody,
  idParams,
  listQuery,
  pinsBody,
  pinsResponse,
  updateCategoryBody,
} from "./schemas.ts";
import { archiveCategory, createCategory, listCategories, pins, setPins, updateCategory } from "./service.ts";

type CategoriesOptions = { db: Database; limiter: Limiter };

export const categoriesRoutes: FastifyPluginAsyncZod<CategoriesOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/categories",
    {
      onRequest,
      schema: {
        querystring: listQuery,
        response: { 200: z.array(categoryResponse), 400: problemResponse, 401: problemResponse, 429: problemResponse },
      },
    },
    (request) => listCategories(db, userOf(request).id, request.query.include_system ?? false),
  );

  app.post(
    "/api/categories",
    {
      onRequest,
      schema: {
        body: createCategoryBody,
        response: {
          201: categoryResponse,
          401: problemResponse,
          404: problemResponse,
          409: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) => reply.code(201).send(await createCategory(db, userOf(request).id, request.body)),
  );

  app.get(
    "/api/categories/pins",
    { onRequest, schema: { response: { 200: pinsResponse, 401: problemResponse, 429: problemResponse } } },
    (request) => pins(db, userOf(request).id),
  );

  app.put(
    "/api/categories/pins",
    {
      onRequest,
      schema: {
        body: pinsBody,
        response: { 200: pinsResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse },
      },
    },
    (request) => setPins(db, userOf(request).id, request.body.category_ids),
  );

  app.patch(
    "/api/categories/:id",
    {
      onRequest,
      schema: {
        params: idParams,
        body: updateCategoryBody,
        response: {
          200: categoryResponse,
          401: problemResponse,
          404: problemResponse,
          409: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    (request) => updateCategory(db, userOf(request).id, request.params.id, request.body),
  );

  app.delete(
    "/api/categories/:id",
    {
      onRequest,
      preParsing: ignoreBody,
      schema: {
        params: idParams,
        response: {
          204: z.null(),
          401: problemResponse,
          404: problemResponse,
          422: problemResponse,
          429: problemResponse,
        },
      },
    },
    async (request, reply) => {
      await archiveCategory(db, userOf(request).id, request.params.id);
      return reply.code(204).send(null);
    },
  );
};
