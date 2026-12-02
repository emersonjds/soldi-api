import { afterEach, describe, expect, it } from "vitest";

import packageJson from "../../../../../package.json" with { type: "json" };
import { buildApp } from "../../../../app.ts";
import { createDatabase } from "../../../../shared/db/client.ts";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";
const unreachableDatabaseUrl = "postgres://soldi:soldi@127.0.0.1:1/soldi";

describe("GET /api/health", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  });

  const appOn = async (url: string) => {
    const { db, pool } = createDatabase(url);
    const app = await buildApp({ db, version: packageJson.version });
    cleanups.push(async () => {
      await app.close();
      await pool.end();
    });
    return app;
  };

  it("health_answers_ok_with_the_version", async () => {
    const response = await (await appOn(databaseUrl)).inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", version: packageJson.version });
  });

  it("answers 500 when the database is unreachable", async () => {
    const response = await (await appOn(unreachableDatabaseUrl)).inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(500);
  });
});
