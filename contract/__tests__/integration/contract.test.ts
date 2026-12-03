import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import packageJson from "../../../package.json" with { type: "json" };
import { buildApp } from "../../../src/app.ts";
import { createDatabase } from "../../../src/shared/db/client.ts";

const unreachableDatabaseUrl = "postgres://soldi:soldi@127.0.0.1:1/soldi";

it("committed_contract_matches_the_served_document", async () => {
  const { db, pool } = createDatabase(unreachableDatabaseUrl);
  const app = await buildApp({ db, version: packageJson.version });
  const served: unknown = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json();
  await app.close();
  await pool.end();
  const committed: unknown = JSON.parse(readFileSync(new URL("../../openapi.json", import.meta.url), "utf8"));

  expect(committed, "contract/openapi.json is stale: run pnpm openapi").toEqual(served);
});
