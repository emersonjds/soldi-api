import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import type { FastifyInstance } from "fastify";
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { z } from "zod";

const problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.int().nonnegative(),
  detail: z.string(),
  errors: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
});

/** An error response: RFC 9457 problem details, sent by `sendProblem`. */
export const problemResponse = { content: { "application/problem+json": { schema: problem } } };

export const registerOpenApi = (app: FastifyInstance, version: string): void => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(fastifySwagger, {
    openapi: { openapi: "3.1.0", info: { title: "soldi", version } },
    transform: jsonSchemaTransform,
  });
  app.register(fastifySwaggerUi, { routePrefix: "/api/docs" });
  app.get("/api/openapi.json", { schema: { hide: true } }, async () => app.swagger());
};
