import { describe, expect, it } from "vitest";

import { normalizeSchema } from "../../normalize.ts";

describe("normalizeSchema", () => {
  it("resolves_refs_against_its_own_components", () => {
    const components = { Health: { type: "object", properties: { status: { type: "string" } } } };

    expect(normalizeSchema({ $ref: "#/components/schemas/Health" }, components)).toEqual({
      type: "object",
      properties: { status: { type: "string" } },
    });
  });

  it("drops_annotations", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      title: "Health",
      description: "Health check",
      deprecated: false,
      example: { title: "x" },
      examples: [{ title: "x" }],
      properties: { title: { type: "string", description: "kept property name" } },
    };

    expect(normalizeSchema(schema, {})).toEqual({ type: "object", properties: { title: { type: "string" } } });
  });

  it("canonicalizes_nullable_type_array_and_any_of_null", () => {
    const canonical = { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] };

    expect(normalizeSchema({ type: ["string", "null"], minLength: 1 }, {})).toEqual(canonical);
    expect(normalizeSchema({ anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] }, {})).toEqual(canonical);
    expect(
      normalizeSchema(
        { oneOf: [{ type: "null" }, { $ref: "#/components/schemas/Name" }] },
        { Name: { type: "string", minLength: 1 } },
      ),
    ).toEqual(canonical);
  });

  it("drops_closed_object_marker", () => {
    expect(normalizeSchema({ type: "object", additionalProperties: false }, {})).toEqual({ type: "object" });
    expect(normalizeSchema({ type: "object", additionalProperties: true }, {})).toEqual({
      type: "object",
      additionalProperties: true,
    });
  });

  it("drops_integer_width_formats_and_safe_integer_bounds_but_keeps_real_bounds", () => {
    expect(
      normalizeSchema({ type: "integer", format: "int64", minimum: -9007199254740991, maximum: 9007199254740991 }, {}),
    ).toEqual({
      type: "integer",
    });
    expect(normalizeSchema({ type: "integer", format: "int32", minimum: 1, maximum: 31 }, {})).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 31,
    });
    expect(normalizeSchema({ type: "string", format: "date" }, {})).toEqual({ type: "string", format: "date" });
  });

  it("compares_required_as_a_set", () => {
    expect(normalizeSchema({ type: "object", required: ["version", "status"] }, {})).toEqual(
      normalizeSchema({ type: "object", required: ["status", "version"] }, {}),
    );
  });
});
