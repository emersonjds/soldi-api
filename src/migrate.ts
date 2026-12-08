import { migrateDatabase } from "./shared/db/migrate.ts";
import { parseEnv } from "./shared/env/env.ts";

await migrateDatabase(parseEnv(process.env).DATABASE_URL);
