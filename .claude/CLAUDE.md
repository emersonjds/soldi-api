# soldi-api

Soldi's REST API in Node.js: Fastify 5 + Drizzle + PostgreSQL, TypeScript strict. It replaces the Rust server in `soldi-web/crates/soldi-server` with the same contract, database, sessions and password hashes (D62, epic SOL-200), and serves `soldi-web` (through its `/api` proxy) and `soldi-app`. Global rules in `~/.claude/CLAUDE.md` apply; this file holds only the delta.

## Backlog: cards live in santi

- Project `SOL` on the santi tracker, shared with soldi-web (`santi backlog SOL`, `santi issues create SOL …`). Never Jira.
- Flow: To Do → In Progress when a branch starts → Done after the merge to `developer`. Branches carry `SOL-<n>`.
- Labels only from the standard set: `frontend`, `backend`, `ux`, `documentation`, `testing`, `performance`, `security`, `ci`, `tech-debt`, `community`, `good-first-issue`, `help-wanted`.

## Card flow (one card per session)

1. Card → In Progress; worktree `../soldi-api-<n>` on `feat|fix|chore/SOL-<n>-<summary>` from `developer`.
2. SDD: `docs/specs/cards/SOL-<n>.md` first (scope, files, acceptance, test list); `architect` writes it for non-port cards, the orchestrator for port cards. Port cards (SOL-204..216) have no panel: the Rust slice and its tests are the spec (`port-slice` skill). A rule that looks wrong is ported as-is and carded.
3. Build: `backend` implements, TDD (unit on `domain.ts`, integration through `app.inject()`, MSW for outbound HTTP); the prompt names the card spec, the Rust slice, the Rust test file and the nearest ported slice to copy.
4. Review: `qa` for auth, sessions, money, migrations, rate limits or > ~200 lines.
5. Merge to `developer`; bump `package.json` and `CHANGELOG.md`; PR `developer` → `main` when CI is green; tag `vX.Y.Z`. Card → Done with what shipped, deviations, follow-ups.

## Sources of truth

- Design and architecture: `docs/specs/2026-12-01-soldi-api-design.md` (read the Architecture section before writing code).
- Product and money decisions D1..D62: `../soldi-web/docs/specs/decisions.md`. Binding.
- Contract: `contract/openapi.json` (frozen copy of `soldi-web/web/openapi.json` until SOL-222).
- Behavior: `../soldi-web/crates/soldi-server/src/<slice>/` and `../soldi-web/crates/soldi-server/tests/<slice>.rs`.

## Layout (vertical slices, functional core)

- `src/modules/<slice>/`: `schemas.ts` (zod contract), `domain.ts` (pure), `repository.ts` (Drizzle, every query takes `userId`), `service.ts` (use cases), `routes.ts` (Fastify plugin), tests in `__tests__/unit/` (pure: no database, no app) or `__tests__/integration/` (database or `app.inject()`); never a test file next to source (guarded by `test/__tests__/unit/layout.test.ts`).
- `src/shared/`: `db`, `http`, `auth`, `limits`, `money`, `today`, `mail`, `observability`, `env`; each is a folder (`shared/<name>/<name>.ts`) with the same `__tests__/{unit,integration}/` split.
- `src/app.ts` builds the app; `src/server.ts` is wiring only (excluded from coverage).
- No classes for services, no DI container, no interface with one implementation, no cross-slice repository import.

## Rules

- Money: `decimal.js` or string, never `Number`; `NUMERIC` columns in `mode: string`; half-even at 2 places (D7).
- "Today" is the São Paulo day from `shared/today/today.ts` (D13).
- Schema: pulled from the sqlx migrations; Drizzle generates no migration until SOL-224.
- Every identifier, test name, comment, commit and doc in English; user-facing strings (mail, error `detail` where the Rust server has pt-BR) stay as the Rust server has them.

## Gitflow and gate

- `main` = release, `developer` = integration (always green). Work branches from `developer`.
- Gate before merge: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test:coverage` (≥ 90% on 4 metrics), contract test green.
- Database for tests: `docker compose up -d postgres` (127.0.0.1:5442), OrbStack.
- Agents commit on each green step; only the orchestrating session merges, pushes, tags or opens PRs.

## Cost discipline

One card per session, `/clear` at the end; graph (`search_graph`/`trace_path`/`get_code_snippet`, index both `soldi-api` and `soldi-web`) and context-mode for all navigation and test output; `qa` only for risky changes; `opus` for code that lands in the repo, `sonnet` for briefs and docs, never Fable in a subagent.
