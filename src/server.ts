import { readFile } from "node:fs/promises";
import { close, init } from "@sentry/node";
import { z } from "zod";

import { buildApp } from "./app.ts";
import { createDatabase } from "./shared/db/client.ts";
import { parseEnv } from "./shared/env/env.ts";
import { sentryOptions } from "./shared/observability/observability.ts";

const env = parseEnv(process.env);
const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")));
const sentry = sentryOptions({ dsn: env.SENTRY_DSN, environment: env.RAILWAY_ENVIRONMENT_NAME, release: version });
if (sentry) init(sentry);
const { db, pool } = createDatabase(env.DATABASE_URL);
const app = await buildApp({ db, version, logger: true });

process.once("SIGTERM", async () => {
  await app.close();
  await pool.end();
  await close(2_000);
});

await app.listen({ host: "0.0.0.0", port: env.PORT });
