import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { validatorCompiler } from "fastify-type-provider-zod";
import { Client, Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import packageJson from "../../../package.json" with { type: "json" };
import { buildApp } from "../../app.ts";
import { createDatabase } from "../db/client.ts";
import { AppError, checkNote, expectRow, fromDatabaseError, rejectNul, toAppError, wrongShape } from "./problem.ts";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";
const unreachableDatabaseUrl = "postgres://soldi:soldi@127.0.0.1:1/soldi";

const caught = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("expected the work to fail");
};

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
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  });

  const answerTo = async (error: unknown) => {
    const { db, pool } = createDatabase(unreachableDatabaseUrl);
    const app = await buildApp({ db, version: packageJson.version });
    app.get("/test/error", async () => {
      throw error;
    });
    cleanups.push(async () => {
      await app.close();
      await pool.end();
    });
    return app.inject({ method: "GET", url: "/test/error" });
  };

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

  it("response_uses_problem_content_type", async () => {
    const response = await answerTo(AppError.notFound());

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toBe("application/problem+json");
    expect(response.json()).toEqual({
      type: "urn:soldi:error:not-found",
      title: "Not found",
      status: 404,
      detail: "Nothing exists here, or you cannot see it.",
    });
  });

  it("internal_error_response_is_500", async () => {
    const response = await answerTo(AppError.internal("other", "boom"));

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("boom");
  });

  it("rate_limited_responses_say_when_to_retry", async () => {
    const response = await answerTo(AppError.tooManyRequests(7));

    expect(response.statusCode).toBe(429);
    expect(response.headers["retry-after"]).toBe("7");
    expect(response.json<{ detail: string }>().detail).toBe("Too many attempts. Try again in 7 seconds.");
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
    expect(checkNote("é".repeat(140))).not.toBeNull();
    expect(thrown(() => checkNote("a".repeat(141)))).toBeInstanceOf(AppError);
    expect(thrown(() => checkNote("a\0b"))).toBeInstanceOf(AppError);
  });

  it("row_not_found_becomes_not_found", () => {
    const error = thrown(() => expectRow([]));

    expect(error).toEqual(AppError.notFound());
    expect(expectRow([{ id: 1 }])).toEqual({ id: 1 });
  });

  it("non_database_error_becomes_internal", async () => {
    const { db, pool } = createDatabase(databaseUrl);
    await pool.end();
    const error = await caught(() => db.execute(sql`SELECT 1`));

    expect(toAppError(error).problem.status).toBe(500);
    expect(toAppError(new Error("boom")).problem.status).toBe(500);
  });

  it("a_pool_timeout_is_busy_with_retry_after", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 50 });
    const held = await pool.connect();
    const error = await caught(() => drizzle({ client: pool }).execute(sql`SELECT 1`));
    held.release();
    await pool.end();

    const response = await answerTo(error);

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
  });

  it("a_pool_timeout_opening_a_transaction_is_busy_with_retry_after", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 50 });
    const held = await pool.connect();
    const error = await caught(() =>
      drizzle({ client: pool }).transaction((transaction) => transaction.execute(sql`SELECT 1`)),
    );
    held.release();
    await pool.end();

    const response = await answerTo(error);

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
  });

  it("database_constraint_errors_are_mapped", async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    const failure = (text: string, values: unknown[] = []) => caught(() => client.query(text, values));
    try {
      await client.query(
        "CREATE TEMP TABLE sample (id int PRIMARY KEY, amount int CHECK (amount > 0), parent int REFERENCES sample (id))",
      );
      await client.query("INSERT INTO sample (id, amount) VALUES (1, 5)");

      const duplicate = await failure("INSERT INTO sample (id, amount) VALUES (1, 5)");
      const negative = await failure("INSERT INTO sample (id, amount) VALUES (2, -1)");
      const orphan = await failure("INSERT INTO sample (id, amount, parent) VALUES (3, 1, 99)");
      await client.query("CREATE UNIQUE INDEX categories_top_color_idx ON sample (amount)");
      const color = await failure("INSERT INTO sample (id, amount) VALUES (4, 5)");
      const syntax = await failure("SELEC 1");
      const nul = await failure("SELECT $1::text", ["a\0b"]);

      expect(fromDatabaseError(duplicate).problem.type).toBe("urn:soldi:error:already-exists");
      expect(fromDatabaseError(negative).problem.status).toBe(422);
      const colorProblem = fromDatabaseError(color).problem;
      expect([colorProblem.status, colorProblem.type]).toEqual([422, "urn:soldi:error:color-taken"]);
      expect(fromDatabaseError(orphan).problem.type).toBe("urn:soldi:error:in-use");
      expect(fromDatabaseError(syntax).problem.status).toBe(500);
      expect(fromDatabaseError(nul).problem.status).toBe(422);
    } finally {
      await client.end();
    }
  });
});
