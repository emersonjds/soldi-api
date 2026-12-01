import { defineConfig } from "drizzle-kit";

const templateUrl = new URL(process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi");
templateUrl.pathname = "/soldi_template";

export default defineConfig({
  dialect: "postgresql",
  out: "./drizzle",
  dbCredentials: { url: templateUrl.href },
  introspect: { casing: "camel" },
  tablesFilter: ["!_sqlx_migrations"],
});
