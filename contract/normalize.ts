export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const annotations = new Set(["description", "title", "example", "examples", "$schema", "deprecated"]);
const integerWidths = new Set(["int32", "int64"]);
const safeIntegerBounds = new Set([Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]);
const nullSchema = { type: "null" };
const componentPrefix = "#/components/schemas/";

const isObject = (value: Json): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNullSchema = (value: Json) => isObject(value) && value.type === "null" && Object.keys(value).length === 1;

const isEmitterNoise = (key: string, value: Json, schema: JsonObject) => {
  if (annotations.has(key)) return true;
  if (key === "additionalProperties") return value === false;
  if (key === "format") return typeof value === "string" && integerWidths.has(value);
  if (key !== "minimum" && key !== "maximum") return false;
  return [schema.type].flat().includes("integer") && typeof value === "number" && safeIntegerBounds.has(value);
};

// Canonical nullable form: `{ anyOf: [<non-null schema>, { type: "null" }] }`.
const canonicalNullable = (schema: JsonObject): JsonObject => {
  const { type, anyOf, oneOf, ...rest } = schema;
  if (Array.isArray(type) && type.length === 2 && type.includes("null")) {
    const nonNullType = type.find((member) => member !== "null") ?? null;
    return { anyOf: [{ ...rest, type: nonNullType }, nullSchema] };
  }
  const union = anyOf ?? oneOf;
  if (type === undefined && Array.isArray(union) && union.length === 2 && union.some(isNullSchema)) {
    const nonNull = union.find((member) => !isNullSchema(member)) ?? null;
    return { ...rest, anyOf: [nonNull, nullSchema] };
  }
  return schema;
};

export const normalizeSchema = (schema: Json, components: Record<string, Json>): Json => {
  if (Array.isArray(schema)) return schema.map((member) => normalizeSchema(member, components));
  if (!isObject(schema)) return schema;
  const { $ref } = schema;
  if (typeof $ref === "string" && $ref.startsWith(componentPrefix)) {
    return normalizeSchema(components[$ref.slice(componentPrefix.length)] ?? null, components);
  }
  const normalized: JsonObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (isEmitterNoise(key, value, schema)) continue;
    if (key === "properties" && isObject(value)) {
      normalized[key] = Object.fromEntries(
        Object.entries(value).map(([name, property]) => [name, normalizeSchema(property, components)]),
      );
    } else if (key === "required" && Array.isArray(value)) {
      normalized[key] = value.toSorted();
    } else {
      normalized[key] = normalizeSchema(value, components);
    }
  }
  return canonicalNullable(normalized);
};
