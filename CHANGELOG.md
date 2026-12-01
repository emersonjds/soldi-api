# Changelog

## 0.1.0

- Scaffold: Fastify 5, Drizzle over `pg`, zod-parsed environment, Vitest with MSW and coverage thresholds, Biome, CI with PostgreSQL.
- `GET /api/health` answers `{ "status": "ok", "version" }` after a `SELECT 1`, as the Rust server does.
