import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";

import packageJson from "../../../../../package.json" with { type: "json" };
import { buildApp } from "../../../../app.ts";
import { createDatabase } from "../../../db/client.ts";
import { AppError, fromDatabaseError, toAppError } from "../../problem.ts";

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

  it("non_database_error_becomes_internal", async () => {
    const { db, pool } = createDatabase(databaseUrl);
    await pool.end();
    const error = await caught(() => db.execute(sql`SELECT 1`));

    expect(toAppError(error).problem.status).toBe(500);
    expect(toAppError(new Error("boom")).problem.status).toBe(500);
  });

  it("a_pool_timeout_is_busy_with_retry_after", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 500 });
    const held = await pool.connect();
    const error = await caught(() => drizzle({ client: pool }).execute(sql`SELECT 1`));
    held.release();
    await pool.end();

    const response = await answerTo(error);

    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("1");
  });

  it("a_pool_timeout_opening_a_transaction_is_busy_with_retry_after", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 500 });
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
