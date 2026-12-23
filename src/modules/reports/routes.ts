import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import { signedIn, userOf } from "../../shared/auth/auth.ts";
import type { Database } from "../../shared/db/client.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import type { Limiter } from "../../shared/limits/limits.ts";
import { categoryReportResponse, monthQuery, savingsYearResponse, yearQuery, yearReportResponse } from "./schemas.ts";
import { getCategoryReport, getSavingsYear, getYearReport } from "./service.ts";

type ReportsOptions = { db: Database; limiter: Limiter };

const problems = { 400: problemResponse, 401: problemResponse, 422: problemResponse, 429: problemResponse };

export const reportsRoutes: FastifyPluginAsyncZod<ReportsOptions> = async (app, { db, limiter }) => {
  const onRequest = signedIn(db, limiter);

  app.get(
    "/api/reports/categories",
    { onRequest, schema: { querystring: monthQuery, response: { 200: categoryReportResponse, ...problems } } },
    (request) => getCategoryReport(db, userOf(request).id, request.query.month),
  );

  app.get(
    "/api/reports/savings",
    { onRequest, schema: { querystring: yearQuery, response: { 200: savingsYearResponse, ...problems } } },
    (request) => getSavingsYear(db, userOf(request).id, request.query.year),
  );

  app.get(
    "/api/reports/year",
    { onRequest, schema: { querystring: yearQuery, response: { 200: yearReportResponse, ...problems } } },
    (request) => getYearReport(db, userOf(request).id, request.query.year),
  );
};
