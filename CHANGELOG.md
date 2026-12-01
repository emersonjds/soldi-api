# Changelog

## 0.2.0

- `src/shared/db/schema.ts` pulled with `pnpm db:pull` from a database migrated by soldi-web's 35 sqlx migrations, vendored in `db/migrations/`; numeric columns stay strings.
- Vitest builds one migrated `soldi_template` per run and clones a database per test file (`createTestDatabase()`).
- Drift check: a test asserts the schema matches the migrated database, and the `drift` workflow (also daily) fails when the vendored migrations differ from soldi-web's.

## 0.1.0

- Scaffold: Fastify 5, Drizzle over `pg`, zod-parsed environment, Vitest with MSW and coverage thresholds, Biome, CI with PostgreSQL.
- `GET /api/health` answers `{ "status": "ok", "version" }` after a `SELECT 1`, as the Rust server does.
