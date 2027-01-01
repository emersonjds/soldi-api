import { readFile } from "node:fs/promises";
import { close, init } from "@sentry/node";
import { z } from "zod";

import { buildApp } from "./app.ts";
import { createDatabase } from "./shared/db/client.ts";
import { parseEnv } from "./shared/env/env.ts";
import { bindOwner } from "./shared/features/features.ts";
import { mailerFromEnv, publicUrl } from "./shared/mail/mail.ts";
import { sentryOptions } from "./shared/observability/observability.ts";

const env = parseEnv(process.env);
const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")));
const sentry = sentryOptions({ dsn: env.SENTRY_DSN, environment: env.RAILWAY_ENVIRONMENT_NAME, release: version });
if (sentry) init(sentry);
// The raw environment: the zod `PORT` default must not make a local run look hosted.
const hosted = process.env.PORT !== undefined || process.env.RAILWAY_ENVIRONMENT !== undefined;
const url = publicUrl(env.SOLDI_PUBLIC_URL, hosted);
const mailer = mailerFromEnv(env.RESEND_API_KEY, env.SOLDI_MAIL_FROM, url);
const { db, pool } = createDatabase(env.DATABASE_URL);
const ownerId = await bindOwner(db, env.SOLDI_OWNER_EMAIL);
const app = await buildApp({ db, version, logger: true, mailer, publicUrl: url, ownerId });

process.once("SIGTERM", async () => {
  await app.close();
  await pool.end();
  await close(2_000);
});

await app.listen({ host: "0.0.0.0", port: env.PORT });
