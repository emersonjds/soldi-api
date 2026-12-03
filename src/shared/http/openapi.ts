import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import type { FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { z } from "zod";

const problem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.int().nonnegative(),
    detail: z.string(),
    errors: z.array(z.object({ field: z.string(), message: z.string() }).meta({ id: "FieldError" })).optional(),
  })
  .meta({ id: "Problem" });

/** An error response: RFC 9457 problem details, sent by `sendProblem`. */
export const problemResponse = { content: { "application/problem+json": { schema: problem } } };

/**
 * The type provider emits every registered schema twice, `<id>` for responses and `<id>Input` for requests.
 * The clients know one name per schema (the Rust contract's), so a request schema keeps its input form under `<id>`.
 * ponytail: a schema used both ways must look the same both ways (true of the shared enums).
 */
const transformObject: typeof jsonSchemaTransformObject = (document) => {
  const text = JSON.stringify(jsonSchemaTransformObject(document));
  const named: ReturnType<typeof jsonSchemaTransformObject> & { components?: { schemas?: Record<string, object> } } =
    JSON.parse(text.replaceAll(/(#\/components\/schemas\/\w+)Input"/g, '$1"'));
  const schemas = named.components?.schemas ?? {};
  for (const [inputName, inputSchema] of Object.entries(schemas).filter(([name]) => name.endsWith("Input"))) {
    if (text.includes(`"#/components/schemas/${inputName}"`))
      schemas[inputName.slice(0, -"Input".length)] = inputSchema;
    delete schemas[inputName];
  }
  return named;
};

export const registerOpenApi = (app: FastifyInstance, version: string): void => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.register(fastifySwagger, {
    openapi: { openapi: "3.1.0", info: { title: "soldi", version } },
    transform: jsonSchemaTransform,
    transformObject,
  });
  app.register(fastifySwaggerUi, { routePrefix: "/api/docs" });
  app.get("/api/openapi.json", { schema: { hide: true } }, async () => app.swagger());
};
