import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import packageJson from "../../../package.json" with { type: "json" };
import { buildApp } from "../../../src/app.ts";
import { createDatabase } from "../../../src/shared/db/client.ts";
import { type Json, normalizeSchema } from "../../normalize.ts";
import { pendingOperations } from "../../pending.ts";

type Content = Record<string, { schema?: Json }>;
type Parameter = { in: string; name: string; required?: boolean; schema?: Json };
type Operation = {
  parameters?: Parameter[];
  requestBody?: { required?: boolean; content?: Content };
  responses?: Record<string, { description?: string; content?: Content }>;
};
type OpenApiDocument = {
  openapi: string;
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Json> };
};

const unreachableDatabaseUrl = "postgres://soldi:soldi@127.0.0.1:1/soldi";
const contract: OpenApiDocument = JSON.parse(readFileSync(new URL("../../openapi.json", import.meta.url), "utf8"));

const operationsOf = (document: OpenApiDocument): Map<string, Operation> =>
  new Map(
    Object.entries(document.paths).flatMap(([path, pathItem]) =>
      Object.entries(pathItem).map(([method, operation]) => [`${method.toUpperCase()} ${path}`, operation]),
    ),
  );

const comparableView = (operation: Operation, document: OpenApiDocument) => {
  const components = document.components?.schemas ?? {};
  const normalizeContent = (content: Content = {}) =>
    Object.fromEntries(
      Object.entries(content).map(([mediaType, media]) => [mediaType, normalizeSchema(media.schema ?? {}, components)]),
    );
  return {
    parameters: Object.fromEntries(
      (operation.parameters ?? []).map((parameter) => [
        `${parameter.in} ${parameter.name}`,
        { required: parameter.required ?? false, schema: normalizeSchema(parameter.schema ?? {}, components) },
      ]),
    ),
    requestBody: operation.requestBody && {
      required: operation.requestBody.required ?? false,
      content: normalizeContent(operation.requestBody.content),
    },
    responses: Object.fromEntries(
      Object.entries(operation.responses ?? {}).map(([status, response]) => [
        status,
        normalizeContent(response.content),
      ]),
    ),
  };
};

describe("contract", () => {
  const contractOperations = operationsOf(contract);
  let generated: OpenApiDocument;
  let generatedOperations: Map<string, Operation>;

  beforeAll(async () => {
    const { db, pool } = createDatabase(unreachableDatabaseUrl);
    const app = await buildApp({ db, version: packageJson.version });
    const response = await app.inject({ method: "GET", url: "/api/openapi.json" });
    await app.close();
    await pool.end();
    generated = response.json<OpenApiDocument>();
    generatedOperations = operationsOf(generated);
  });

  afterAll(() => {
    console.info(`contract: ${pendingOperations.size} pending of ${contractOperations.size}`);
    console.info([...pendingOperations].join("\n"));
  });

  it("every_contract_operation_is_generated_or_pending", () => {
    const missing = [...contractOperations.keys()].filter(
      (operation) => !generatedOperations.has(operation) && !pendingOperations.has(operation),
    );

    expect(missing).toEqual([]);
  });

  it("generated_operations_match_the_contract", () => {
    for (const [operationKey, contractOperation] of contractOperations) {
      const generatedOperation = generatedOperations.get(operationKey);
      if (pendingOperations.has(operationKey) || !generatedOperation) continue;
      const expected = comparableView(contractOperation, contract);
      const actual = comparableView(generatedOperation, generated);

      expect(actual.parameters, `${operationKey} parameters`).toEqual(expected.parameters);
      expect(actual.requestBody, `${operationKey} request body`).toEqual(expected.requestBody);
      expect(actual.responses, `${operationKey} responses`).toEqual(expected.responses);
    }
  });

  it("no_pending_operation_is_generated", () => {
    expect([...pendingOperations].filter((operation) => generatedOperations.has(operation))).toEqual([]);
  });

  it("no_generated_operation_is_outside_the_contract", () => {
    expect([...generatedOperations.keys()].filter((operation) => !contractOperations.has(operation))).toEqual([]);
  });

  it("every_pending_entry_is_a_contract_operation", () => {
    expect([...pendingOperations].filter((operation) => !contractOperations.has(operation))).toEqual([]);
  });
});
