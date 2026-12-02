# soldi-api design (2026-12-01)

Epic SOL-200, decision D62 in `soldi-web/docs/specs/decisions.md`.

## Goal

Rewrite Soldi's Rust server (`soldi-web/crates/soldi-server`, axum + sqlx) as a Node.js service with the same HTTP contract, on the same PostgreSQL database, so the switch is invisible to registered people: same routes, same JSON, same cookies, same sessions, same password hashes. The web (`soldi-web`) and the mobile app (`soldi-app`) keep their generated clients unchanged.

Non-goals until the cutover (SOL-221): new endpoints, contract changes, schema changes, behavior fixes. A bug found while porting is ported as-is, carded, and fixed after the cutover in both clients' interest. Parity first.

## Stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node 24 LTS, ESM, TypeScript strict | Whole stack in TypeScript (D62) |
| HTTP | Fastify 5 | Schema-first routes, `inject()` for tests without a socket, fast |
| Schemas and OpenAPI | zod 4 + `fastify-type-provider-zod` + `@fastify/swagger` + `@fastify/swagger-ui` | One zod schema validates, types the handler and generates `/api/openapi.json` |
| Database | PostgreSQL 17, Drizzle ORM over `pg` | Typed SQL close to the sqlx queries; `drizzle-kit pull` reads the existing schema |
| Money | `decimal.js`, strings at the boundary, `NUMERIC` as `mode: string` | Never a float (D7) |
| Passwords | `@node-rs/argon2`, argon2id, m=19456 t=2 p=1 | Verifies the PHC strings the Rust `Argon2::default()` wrote |
| Dates | `Intl.DateTimeFormat` with `America/Sao_Paulo`, `YYYY-MM-DD` strings | "Today" is the São Paulo day (D13); no date library |
| Mail | Resend over `fetch` | Same as `mail.rs`; no SDK |
| Errors | RFC 7807 `application/problem+json` | Same `type`/`title`/`status`/`detail` as `error.rs` |
| Observability | pino logs, `@sentry/node` without personal or money data | D38 |
| Tests | Vitest: unit tests on `domain.ts` and `shared/`, integration tests through `app.inject()` against the compose PostgreSQL, MSW (`msw/node`) for every outbound HTTP call (Resend, Sentry); coverage ≥ 90% on 4 metrics | Same bar as the Rust suite; no test touches the network |
| Lint and format | Biome | Same tool as `soldi-web/web` |
| Package manager | pnpm | Same as `soldi-web/web` |

## Architecture: vertical slices with a functional core

The service is a modular monolith cut by feature, the same slices the Rust server has. Each slice owns its route, rules and queries; nothing about a feature lives outside its folder except the shared kernel.

```
src/
  app.ts                 buildApp(): registers plugins and every slice; the composition root
  server.ts              reads env, buildApp(), listen (wiring only, excluded from coverage)
  shared/
    db/                  Drizzle client and schema.ts (pulled, never hand-designed)
    http/                problem+json errors, body limits, client IP, security headers
    auth/                current-user plugin: session cookie -> CurrentUser
    limits/limits.ts     in-memory rate-limit budgets (D39, D41, D42)
    money/money.ts       Decimal helpers, half-even at 2 places
    today/today.ts       São Paulo day, SOLDI_TODAY override
    mail/mail.ts         Resend client and templates
    observability/observability.ts  Sentry init and scrubbing
    env/env.ts           zod-parsed environment
  modules/
    <slice>/             auth, settings, categories, transactions, bills, months, cofrinhos, reports, onboarding
      schemas.ts         zod request/response schemas: the contract of this slice
      domain.ts          pure rules, no I/O; most unit tests live here
      repository.ts      Drizzle queries; every query takes userId
      service.ts         use cases: (db, currentUser, input) -> output, orchestrates domain + repository
      routes.ts          Fastify plugin: schemas in, service call, status codes out
      __tests__/unit/         pure tests: no database, no app
      __tests__/integration/  database or app.inject() tests
```

Rules:

- Dependencies point inward: `routes -> service -> domain` and `service -> repository`. `domain.ts` imports nothing from Fastify, Drizzle or `shared/db`.
- A slice never imports another slice's `repository.ts` or `routes.ts`. Cross-slice reads go through the other slice's `service.ts` (the Rust code does the same through its modules).
- Plain functions and plain objects. No classes for services, no DI container, no repository interfaces with one implementation: the database is passed as an argument, and tests use the real database.
- Every query filters by the session's `userId`. No cross-user endpoint exists.
- Money stays a string or a `Decimal`; `Number()` on money is a review blocker.

Why this shape: it maps one-to-one onto `domain.rs` / `repo.rs` / `service.rs` / `handler.rs`, so each port is a file-by-file translation a reviewer can diff against the Rust slice; a junior finds a feature in one folder; the pure `domain.ts` keeps the money rules testable without a database. Rejected: layered MVC (one feature spread over controllers/services/models folders), full hexagonal/DDD with ports and adapters (one database and one transport do not pay for the indirection), NestJS (decorators and a DI container for a service this size).

## Compatibility checklist (cutover blockers)

- Cookies: `__Host-soldi_session` (30 days) and `__Host-soldi_device` (180 days), `HttpOnly; Secure; SameSite=Lax; Path=/`; the plain names only when the request is not HTTPS; `__Host-` read first.
- Session tokens: stored as SHA-256 of the token, same table and columns; a session issued by the Rust server is valid on soldi-api and the reverse.
- Passwords: existing argon2id PHC strings verify; new hashes use the same parameters.
- Error bodies and status codes equal to `error.rs` for every case the Rust tests assert.
- Rate-limit budgets and keys equal to `limits.rs`.
- `/api/health`, `/api/openapi.json`, `/api/docs` at the same paths.
- `SOLDI_TODAY` keeps working as a runtime override.

## Spec-driven delivery

Every card starts with `docs/specs/cards/SOL-<n>.md` before any code: scope, the files it creates, acceptance criteria and the test list. For a port card the test list is the checklist of Rust tests to port (from the `port-slice` skill) plus the unit tests of the slice's `domain.ts` and the MSW handlers it needs. Code is written only against that list, red first.

Test layers:

- Unit (`<module>/__tests__/unit/*.test.ts`, e.g. `domain.test.ts` and `shared/<name>/__tests__/unit/`): pure rules, no database, no app, no network. `pnpm test:unit`.
- Integration (`<module>/__tests__/integration/*.test.ts`, `routes.test.ts` per slice; `pnpm test:integration`): `buildApp()` + `app.inject()` against the compose PostgreSQL, one cloned database per test file.
- Outbound HTTP: MSW `setupServer` in `test/msw.ts`, shared handlers for Resend and Sentry, `onUnhandledRequest: "error"` so a forgotten mock fails the test.

## Parity strategy

1. The frozen contract is `contract/openapi.json`, copied from `soldi-web/web/openapi.json`. A contract test compares the generated document with it, route by route; unported routes sat in a pending set that only shrank (SOL-203) until SOL-216 emptied and removed it; every contract operation is now generated.
2. Every Rust integration test in `crates/soldi-server/tests/*.rs` and every `#[cfg(test)]` unit test is ported to Vitest before the code that makes it pass (skill `port-slice`). The test names keep the Rust intent in English.
3. The schema is pulled from a database migrated by the 35 sqlx migrations; a drift check fails CI when soldi-web adds a migration soldi-api lacks (SOL-202). Until the cutover, schema changes are avoided; one that is unavoidable lands in sqlx first and is re-pulled the same day.
4. Staging parity run (SOL-220): the web e2e suite against soldi-api, and byte-equal JSON for sampled reads on a production snapshot.

## Topology after the cutover

- `soldi-web`: Railway service, Caddy serving the static export with the security headers and CSP hashes, `/api/*` proxied to soldi-api over the private network (one origin for the browser and the `__Host-` cookie).
- `soldi-api`: Railway service with its own public domain, used by `soldi-app`; private address used by soldi-web's proxy.
- PostgreSQL: the existing production database, unchanged.
- Rollback: the Rust service stays deployed and idle for one week; switching soldi-web's proxy back is the rollback. No schema change means no data rollback.

## Card map

SOL-201 scaffold, SOL-202 schema, SOL-203 contract, SOL-204 core, SOL-205 auth, SOL-206 reset and verification, SOL-207 account and onboarding, SOL-208 settings, SOL-209 categories, SOL-210 transactions, SOL-211 series, SOL-212 bills, SOL-213 months, SOL-214 forecast, SOL-215 cofrinhos, SOL-216 reports, SOL-217 security scan, SOL-218 staging deploy, SOL-219 soldi-web as its own service, SOL-220 parity run, SOL-221 cutover, SOL-222 contract ownership, SOL-223 Rust deletion, SOL-224 Drizzle owns migrations.

Order: 201 → 202 → 203 → 204 → 205 → 206 → 207 → 208 → 209 → 210 → 211 → 212 → 213 → 214 → 215 → 216 → 217 → 218, with 219 any time after 218; then 220 → 221 → 222 → 223 → 224. One card per session.
