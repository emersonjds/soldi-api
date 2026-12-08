# soldi-api

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](LICENSE) [![Open source](https://img.shields.io/badge/open%20source-yes-brightgreen)](https://opensource.org/license/agpl-v3)

> **Soldi - Gestão Financeira Pessoal**: de graça pra sempre. Ajuda você a cuidar melhor do seu dinheiro e a saber com antecedência o que entra e o que sai.

Soldi's REST API: Node.js, Fastify, Drizzle and PostgreSQL, in TypeScript. It serves [soldi-web](https://github.com/emersonjds/soldi-web) and [soldi-app](https://github.com/emersonjds/soldi-app).

## How the repos fit

- [soldi-web](https://github.com/emersonjds/soldi-web): the web app (Next.js, in `web/`) plus the original Rust server (`crates/`).
- [soldi-api](https://github.com/emersonjds/soldi-api): the Node/Fastify API that production runs at https://getsoldi.app/api (health at `/api/health`).
- [soldi-app](https://github.com/emersonjds/soldi-app): the Expo mobile app.

## Status

Version 0.18.8, running in production at https://getsoldi.app/api (health at `/api/health`). It replaces the Rust server that still lives in soldi-web, with the same contract, database, sessions and password hashes. Design: [`docs/specs/2026-12-01-soldi-api-design.md`](docs/specs/2026-12-01-soldi-api-design.md). Release notes are in [`CHANGELOG.md`](CHANGELOG.md).

## Stack

- Node.js 24 or newer, TypeScript strict, pnpm.
- Fastify 5 with `fastify-type-provider-zod` (zod schemas) and OpenAPI through `@fastify/swagger`.
- Drizzle ORM on PostgreSQL. Money is `decimal.js` or a string, never a float.
- Vitest with MSW, Biome for lint and format, Sentry for errors.

## Run locally

```sh
pnpm install
cp .env.example .env              # DATABASE_URL, PORT, SENTRY_DSN, RESEND_API_KEY, SOLDI_MAIL_FROM, SOLDI_PUBLIC_URL
docker compose up -d postgres     # PostgreSQL on 127.0.0.1:5442
pnpm dev
```

The database schema lives in `src/shared/db/schema.ts`. `pnpm db:generate` writes the next migration into `drizzle/`; `node dist/migrate.js` applies them when the container starts, before the server. Migration `0000_baseline` holds the 35 sqlx migrations of the Rust server, and a database they built is adopted without running it (SOL-224).

## Layout

Vertical slices with a pure core.

- `src/modules/<slice>/`: `schemas.ts` (zod contract), `domain.ts` (pure rules), `repository.ts` (Drizzle, every query takes `userId`), `service.ts` (use cases), `routes.ts` (Fastify plugin). Tests live in `__tests__/unit/` and `__tests__/integration/`.
- `src/shared/`: `db`, `http`, `auth`, `limits`, `money`, `today`, `mail`, `observability`, `env`.
- `src/app.ts` builds the app; `src/server.ts` is wiring only.
- `contract/openapi.json`: the OpenAPI document the clients generate their types from. `pnpm openapi` regenerates it, and the contract test fails when it is stale.
- `docs/specs/`: design and card specs.

## Checks

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:coverage     # Vitest, at least 90% on all four metrics
```

## Release

From an up-to-date `developer` branch, with the version entry already in `CHANGELOG.md`:

```sh
scripts/release.sh prepare X.Y.Z <entry-file>   # in the card worktree: bump, openapi, CHANGELOG, gate, commit
scripts/release.sh ship X.Y.Z <branch>          # merge, release PR, tag vX.Y.Z, GitHub release
```

The `Dockerfile` and `railway.json` describe the deployed image.

## Contributing

Work branches start from `developer` and merge back into it; `main` holds releases. Commits follow Conventional Commits. Cards and sprints are tracked in santi under project `SOL`, shared with soldi-web.

## License

AGPL-3.0-only. See [`LICENSE`](LICENSE).
