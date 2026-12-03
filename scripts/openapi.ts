import { writeFileSync } from "node:fs";

import packageJson from "../package.json" with { type: "json" };
import { buildApp } from "../src/app.ts";
import { createDatabase } from "../src/shared/db/client.ts";

const { db, pool } = createDatabase("postgres://soldi:soldi@127.0.0.1:1/soldi");
const app = await buildApp({ db, version: packageJson.version });
const document: unknown = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json();
await app.close();
await pool.end();
writeFileSync(new URL("../contract/openapi.json", import.meta.url), `${JSON.stringify(document, null, 2)}\n`);
