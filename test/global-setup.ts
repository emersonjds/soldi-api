import { createMigratedDatabase } from "../db/migrate.ts";

export const setup = async () => {
  await createMigratedDatabase(
    process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi",
    "soldi_template",
  );
};
