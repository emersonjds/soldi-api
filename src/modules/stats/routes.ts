import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";

import type { Database } from "../../shared/db/client.ts";
import { users } from "../../shared/db/schema.ts";
import { problemResponse } from "../../shared/http/openapi.ts";
import { AppError } from "../../shared/http/problem.ts";
import { publicStatsResponse } from "./schemas.ts";

const CACHE_SECONDS = 300;

type StatsOptions = { db: Database };

export const statsRoutes: FastifyPluginAsyncZod<StatsOptions> = async (app, { db }) => {
  let cached: { people: number; expiresAt: number } | undefined;

  const countPeople = async (): Promise<number> => {
    if (cached && Date.now() < cached.expiresAt) return cached.people;
    const people = await db.$count(users).catch(() => {
      throw AppError.busy();
    });
    cached = { people, expiresAt: Date.now() + CACHE_SECONDS * 1000 };
    return people;
  };

  app.get(
    "/api/stats/public",
    { schema: { response: { 200: publicStatsResponse, 503: problemResponse } } },
    async (_request, reply) => {
      const people = await countPeople();
      reply.header("cache-control", `public, max-age=${CACHE_SECONDS}`);
      return { people };
    },
  );
};
