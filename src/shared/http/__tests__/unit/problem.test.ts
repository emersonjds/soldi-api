import { validatorCompiler } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { AppError, checkNote, expectRow, rejectNul, wrongShape } from "../../problem.ts";

const thrown = (work: () => unknown): unknown => {
  try {
    work();
  } catch (error) {
    return error;
  }
  throw new Error("expected the work to throw");
};

const shapeOf = (schema: z.ZodType, input: unknown) => {
  const result = validatorCompiler({ schema, method: "POST", url: "/test", httpPart: "body" })(input);
  const issues = typeof result === "object" && "error" in result && Array.isArray(result.error) ? result.error : [];
  const [firstIssue] = issues;
  if (!firstIssue) throw new Error("expected an issue");
  return wrongShape(firstIssue).problem;
};

describe("AppError", () => {
  it("validation_lists_field_errors_with_422", () => {
    const { problem } = AppError.invalid("email", "must be an email address");

    expect(problem.status).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:validation");
    expect(problem.errors?.[0]?.field).toBe("email");
  });

  it("conflict_puts_its_slug_in_the_type", () => {
    const { problem } = AppError.conflict("already-onboarded", "Done before.");

    expect(problem.status).toBe(409);
    expect(problem.type).toBe("urn:soldi:error:already-onboarded");
    expect(problem.detail).toBe("Done before.");
  });

  it("a_broken_rule_is_a_422_with_its_slug", () => {
    const { problem } = AppError.rule("month-before-opening", "Too early.");

    expect(problem.status).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:month-before-opening");
    expect(problem.detail).toBe("Too early.");
  });

  it("internal_error_hides_its_message", () => {
    const { problem } = AppError.internal("other", "password=hunter2");

    expect(problem.status).toBe(500);
    expect(problem.detail).not.toContain("hunter2");
  });

  it("every_status_maps_to_its_code", () => {
    expect(AppError.badRequest("x").problem.status).toBe(400);
    expect(AppError.unauthorized().problem.status).toBe(401);
    expect(AppError.invalidCredentials().problem.status).toBe(401);
    expect(AppError.forbidden().problem.status).toBe(403);
    expect(AppError.notFound().problem.status).toBe(404);
  });

  it("a_wrong_shape_names_only_the_top_level_key", () => {
    const bills = z.object({ bills: z.array(z.object({ amount: z.string() })) });
    const nested = z.object({ m: z.object({ "a b": z.string() }) });
    const kind = z.object({ kind: z.enum(["income", "expense"]) });
    const signIn = z.strictObject({ email: z.string() });

    expect(shapeOf(bills, { bills: [{ amount: "1" }, { amount: 5 }] }).errors?.[0]?.field).toBe("bills");
    expect(shapeOf(nested, { m: { "a b": 5 } }).errors?.[0]?.field).toBe("m");
    expect(shapeOf(z.array(z.string()), [5]).errors?.[0]?.field).toBe("body");
    expect(shapeOf(kind, { kind: "blue" }).errors?.[0]?.field).toBe("kind");
    expect(shapeOf(signIn, { email: "a@b.c", role: "admin" }).errors?.[0]?.field).toBe("role");
    expect(shapeOf(signIn, 5).errors?.[0]?.field).toBe("body");
  });

  it("a_nested_unknown_or_missing_field_is_named_by_its_own_key", () => {
    const bills = z.object({ bills: z.array(z.strictObject({ name: z.string(), due_day: z.int() })) });

    expect(shapeOf(bills, { bills: [{ name: "x", due_day: 1, foo: 1 }] }).errors?.[0]?.field).toBe("foo");
    expect(shapeOf(bills, { bills: [{ due_day: 1 }] }).errors?.[0]?.field).toBe("name");
  });

  it("a_non_object_body_is_named_a_json_object", () => {
    const problem = shapeOf(z.strictObject({ email: z.string() }), 5);

    expect(problem.status).toBe(422);
    expect(problem.detail).toBe("Invalid input: expected a JSON object, received number");
    expect(problem.errors).toEqual([{ field: "body", message: problem.detail }]);
  });

  it("nul_characters_are_refused", () => {
    expect(thrown(() => rejectNul("name", "a\0b"))).toBeInstanceOf(AppError);
    expect(rejectNul("name", "ab")).toBeUndefined();
  });

  it("a_note_is_trimmed_up_to_140_characters_and_blank_is_none", () => {
    expect(checkNote("  Plano  ")).toBe("Plano");
    expect(checkNote("   ")).toBeNull();
    expect(checkNote("\ufeff")).toBe("\ufeff");
    expect(checkNote("\u0085Plano\u0085")).toBe("Plano");
    expect(checkNote("é".repeat(140))).not.toBeNull();
    expect(thrown(() => checkNote("a".repeat(141)))).toBeInstanceOf(AppError);
    expect(thrown(() => checkNote("a\0b"))).toBeInstanceOf(AppError);
  });

  it("row_not_found_becomes_not_found", () => {
    const error = thrown(() => expectRow([]));

    expect(error).toEqual(AppError.notFound());
    expect(expectRow([{ id: 1 }])).toEqual({ id: 1 });
  });
});
