import { DrizzleQueryError } from "drizzle-orm/errors";
import { ZodError } from "zod";

import { describeCause } from "./shared/cause/cause.ts";
import { migrateDatabase } from "./shared/db/migrate.ts";
import { parseEnv } from "./shared/env/env.ts";

const causeOf = (error: unknown) => {
  if (error instanceof ZodError) return { variables: error.issues.map((issue) => issue.path.join(".")) };
  return describeCause(error instanceof DrizzleQueryError ? error.cause : error);
};

try {
  await migrateDatabase(parseEnv(process.env).DATABASE_URL);
} catch (error) {
  console.error(JSON.stringify({ level: "error", msg: "migration failed", cause: causeOf(error) }));
  // A connection the failure left open would keep the process, and the deploy, waiting.
  process.exit(1);
}
