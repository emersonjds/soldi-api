import { readFile } from "node:fs/promises";
import { z } from "zod";

import { buildApp } from "./app.ts";
import { createDatabase } from "./shared/db/client.ts";
import { parseEnv } from "./shared/env.ts";

const env = parseEnv(process.env);
const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")));
const { db, pool } = createDatabase(env.DATABASE_URL);
const app = await buildApp({ db, version });

process.once("SIGTERM", async () => {
  await app.close();
  await pool.end();
});

await app.listen({ host: "0.0.0.0", port: env.PORT });
