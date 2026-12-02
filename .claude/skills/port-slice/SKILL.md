---
name: port-slice
description: Port one slice of Soldi's Rust server (soldi-web/crates/soldi-server) to soldi-api with identical behavior. Use on every port card (SOL-204..216) before writing code.
---

# Port a Rust slice to soldi-api

The Rust slice and its tests are the spec. Parity first: no fix, no rename, no new behavior.

1. **Map.** With the graph (index `soldi-web` if needed), list the slice's handlers, service functions, domain rules and repo queries in `../soldi-web/crates/soldi-server/src/<slice>/`, and every test in `../soldi-web/crates/soldi-server/tests/<slice>.rs` plus the slice's `#[cfg(test)]` modules. Write the list as the test checklist of `docs/specs/cards/SOL-<n>.md` (SDD: the card spec exists before any code), with the MSW handlers the slice needs for outbound HTTP.
2. **Red.** Port the tests first, one Vitest file per Rust file: `src/modules/<slice>/__tests__/unit/domain.test.ts` for unit tests, `src/modules/<slice>/__tests__/integration/routes.test.ts` for integration tests through `app.inject()` against the compose PostgreSQL. Keep each Rust test's intent and assertions (status, problem+json body, JSON fields, money strings). One red run, reported.
3. **Green.** Translate file by file: `domain.rs` → `domain.ts`, `repo.rs` → `repository.ts` (Drizzle; keep the SQL shape, `userId` on every query, raw `sql` only where the Rust query needs it), `service.rs` → `service.ts`, `handler.rs` → `routes.ts` + `schemas.ts` (zod from the contract's schemas). Copy the nearest already-ported slice for structure. One green run, reported.
4. **Contract.** The contract test must pass: every contract operation is generated and matches the contract.
5. **Gate.** `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:coverage` through `ctx_execute`, coverage ≥ 90% on 4 metrics.
6. **Deviations.** Anything that could not match the Rust server exactly (library behavior, rounding, ordering) goes into the report and a follow-up card; never silently.

Traps:

- `NUMERIC` comes back as a string; sum with `decimal.js`, round half-even at 2 places, serialize with two decimals the way `rust_decimal` does.
- Dates are `YYYY-MM-DD` strings in São Paulo time; never `new Date()` for "today" outside `shared/today/today.ts`.
- `serde` field names and `Option` → `null` vs absent: match the contract, not TypeScript habits.
- Ordering: copy the `ORDER BY` exactly; JSON arrays are compared in order.
