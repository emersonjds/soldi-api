# Changelog

## Unreleased

- A card may carry `network`, optional: `visa`, `mastercard`, `elo`, `amex` or `hipercard`. Absent on edit keeps it, `null` clears it, and stored cards stay without one (SOL-310).
- The migration `0008_card_network` adds one nullable column (SOL-310).

## 0.31.1

- A deleted entry of a series stays deleted at the 60-month cap and at the entry quota, and its month is not owed when the series becomes a conta fixa. The migration `0007_series_grown_through` adds one nullable column (SOL-299).

## 0.31.0

- Deleting a card ends the repeated purchases on it: the ones dated after today go, what was bought until today and every parcela stay in its faturas. A subscription moved to another card goes on there (SOL-305).
- A purchase written at the same moment its card is deleted is refused instead of staying on the deleted card (SOL-305).
- A card may carry `credit_limit`, optional, as a reminder only: no total, balance or projection reads it. Absent on edit keeps it, `null` clears it (SOL-297).
- Two edits of one conta at the same moment no longer undo each other (SOL-297).
- The migration `0006_card_credit_limit` adds one nullable column (SOL-297).

## 0.30.0

- The owner opens a new menu to nobody, to himself or to everyone: `GET /api/admin/features` and `PUT /api/admin/features/{feature}`; any other account gets 404. First menu: `cards`, off (SOL-301).
- `User` carries `admin` and `features`, the menus that account sees now, on all five answers that return it (SOL-301).
- `SOLDI_OWNER_EMAIL` binds the owner once, by the id of the verified account with that address; without it nobody is the owner (SOL-301).
- The migration `0005_feature_toggles` adds two tables and changes none (SOL-301).

## 0.29.0

- Every conta and fatura enters the balance by itself on its due day: contas fixas, variable contas (with the month's amount) and faturas. No month reads late any more: `overdue` is always false (SOL-295).
- A month whose day passed with nothing booked reads `skipped`: it leaves the balance, and `POST /api/bills/{id}/pay` still books it on any date (SOL-295).
- What a fatura leaves unpaid, or a deleted fatura, passes to the card's next fatura. The first fatura after this release gathers every older open one (SOL-295).
- A purchase dated in a settled fatura raises that fatura's payment, and deleting or lowering it gives the difference back; changing the card's days never charges a payment twice (SOL-295, SOL-291).
- Undoing a payment, or deleting it, takes the month out of the balance for good (SOL-295).
- The migration `0004_settle_on_due_day` starts variable contas and cards on the deploy day; the balance does not change with it, and the projection may rise once (SOL-295).

## 0.28.1

- Deleting is deleting: a deleted payment of a conta fixa or parcelada, alone or by period, skips that month instead of owing it again today; its own amount and the other months stay. A fatura stays open, because its purchases still exist (SOL-294).
- The deleted last entry of a series without end no longer comes back; the series goes on after it (SOL-294).
- Undoing a payment (`DELETE /api/bills/{id}/pay`) owes the month again, also when it had been skipped before (SOL-294).

## 0.28.0

- A payment of a conta fixa or fatura keeps the month it pays apart from its date: Pagar takes any date from the opening date to 2100, and `PATCH /api/transactions/{id}` takes `bill_month`. Balance and reports follow the date; paid, overdue, fatura and parcela follow the month (SOL-290).
- The month view gives each paid bill its `payment_date`, and the current month lists earlier months scheduled for later (SOL-290).
- Undo removes the payment of that month only, and auto-pay skips a month paid early (SOL-290).
- Two edits of the same payment at once keep both changes (SOL-290).
- Operation: migration `0003_bill_month` adds one nullable column and rebuilds one index on `transactions`; see the rollback notes in `docs/specs/cards/SOL-290.md` before going back to 0.27.0.

## 0.27.0

- The first research result of a finished month is stored and answered from then on, to one audience only, so two runs can never be compared; still in code only, with no route (SOL-283).
- Operation: migration `0002_research_results` adds one empty table (SOL-283).

## 0.26.1

- The code that adopted a database built by the former Rust server is gone, with its parity script and port instructions; production already records every migration (SOL-285).

## 0.26.0

- The first research statistic, spending per category, exists in code only, with no route: it counts people whose latest decision is a grant, needs 50 people per band (1,000 for a reader with a customer base), and leaves out a category whose spenders share one band (SOL-280).
- A failed migration logs its code, table and stack, never the database message; it ends at once, and gives up on a database that does not answer the connection within 5 seconds (SOL-281).
- Operation: local development and CI run PostgreSQL 18, as production does. The local volume is new; the old one is left untouched (SOL-282).

## 0.25.1

- An internal error logs its code, table and stack, never the message, which can quote a value the database refused; a refused mail logs its HTTP status as a code (SOL-279).

## 0.25.0

- `GET /api/me/consents` and `PUT /api/me/consents/research` read and record the optional consent "Contribuir com pesquisas": off until the user grants it, revocable at any time, each decision kept with its date and policy version and deleted with the account (SOL-251).
- Operation: migration `0001_consent_events` adds one empty table (SOL-251).

## 0.24.0

- Signed-in reads have a budget of 600 a minute per user; past it the answer is `429` with `Retry-After`, now in the contract of every signed-in read (SOL-276).
- An account holds up to 300 contas fixas and cards, 500 categories and 100 cofrinhos, archived ones included; one more is a `422` with `bill-limit`, `category-limit` or `cofrinho-limit` (SOL-276).
- The opening date and a cofrinho deadline go from 2000 to 2100, like entries; a cofrinho edit accepts its stored deadline sent back unchanged (SOL-276).
- An address gets up to 4 verification mails an hour, the sign-up one plus three resends; past it `POST /api/me/email-verification` answers `429` (SOL-276).
- Changing or resetting the password returns the trusted-device cookie for the device that did it, and the reset mail greets without a name (SOL-276).
- Operation: a statement stops after 15 seconds, and a lock wait after 5 seconds answers `503 busy`; migrations have no statement limit. A lost database connection logs `database: a connection was lost` and the server keeps running (SOL-276).

## 0.23.0

- GET /api/stats/public returns the total number of accounts for the landing counter, cached for 5 minutes (SOL-269).

## 0.22.0

- Sign-up sends one welcome email, "Sua conta no Soldi foi criada", that carries the email confirmation link; a mail failure never fails sign-up and is reported to Sentry (SOL-250).

## 0.21.0

- Cofrinhos: a goal past its deadline comes with `overdue: true` and no monthly suggestion; `next_contribution` keeps a series' own day (the 31st stays 31), says when a counted series ends (`until`), and includes a conta fixa that deposits into the cofrinho (SOL-197).
- Comments trimmed to facts the code cannot show (SOL-258).

## 0.20.1

- `GET /api/months?from&to` takes up to 24 months, the span of the planilha (a year back, the current month and eleven ahead) (SOL-253).

## 0.20.0

- `GET /api/months?from=YYYY-MM&to=YYYY-MM` answers up to twelve month views and their entries in one request, reading the history since the opening date once instead of once per month; the planilha loads with it (SOL-253).

## 0.19.2

- README tagline in English, matching the GitHub description (SOL-248).

## 0.19.1

- The container runs `node dist/migrate.js` before the server. 0.19.0 relied on Railway's pre-deploy command from `railway.json`, which Railway does not read for this service, so the migrator never ran in production (SOL-224).

## 0.19.0

- Drizzle owns the schema: `drizzle/0000_baseline.sql` is the 35 sqlx migrations of the Rust server, unchanged. Railway runs `node dist/migrate.js` before every deploy; on a database the Rust server built it records the baseline as applied without running it, and it refuses any other `_sqlx_migrations` state. New schema changes go through `pnpm db:generate`. The sqlx drift check against soldi-web is retired (SOL-224).

## 0.18.9

- README aligned with soldi-app and soldi-web, with license and open-source badges and the project's promise line (SOL-246, SOL-247). No API change.

## 0.18.8

- A one-off Guardar (a deposit into Economia or a cofrinho) dated after today is refused with `future-guardar`, on create and on edit, like a future Resgate; a device clock ahead of São Paulo no longer hides the money until that date. Series may still start in the future: their deposits are planned (D58) (SOLM-86).

## 0.18.7

- Cofrinhos "guardado no mês" counts from the opening date, like Guardado on the month: a deposit left before a later opening date no longer shows on one screen and not the other (SOL-195).

## 0.18.6

- Names sort the way Portuguese does, accents and case ignored: "Água" sits with the A's instead of after "Zebra", in the cofrinhos list, the category and year reports, and bills due on the same day. Bills are re-sorted in code, so the order no longer depends on the database collation (SOL-233).

## 0.18.5

- The categories report answers a share of a zero total as `"0.0"`, the same as the year report and every other percentage, instead of `"0"` (SOL-234).

## 0.18.4

- Every `/api` answer except `/api/health` and `/api/docs` now carries `Cache-Control: no-store`, so balances, entries and the profile never stay in a shared device's or an intermediate cache after sign-out (SOL-238).

## 0.18.3

- A client now has 30 s to send a whole request, the same budget as the handler; a slower one gets 408 and the socket closes, so a slowloris-style client can no longer hold sockets open even without Railway's edge in front (SOL-237).

## 0.18.2

- Comments in `src/` cut from about 8% to 4.3% of lines: what is left is external constraints, quirks and decision references. No behavior or contract change (SOL-243).
- The default category seed is built from objects with named fields by one `seed()` builder, and a subcategory whose parent is missing throws instead of getting an empty color. A snapshot test pins all 41 seed rows.
- `period()` returns named `{ from, to }` bounds and the category goal check takes named fields instead of positional booleans.

## 0.18.1

- A resgate keeps its kind and category: a PATCH that turns it into a Saída or moves it out of Resgate answers 422 instead of leaving the cofrinho and Guardado out of step. `Resgate` takes only the resgates the Cofrinhos screen writes; an Entrada typed straight into it, or moved into it, answers 422 (SOL-194).

## 0.18.0

- soldi-api owns the contract now: `pnpm openapi` writes the document `/api/openapi.json` serves to `contract/openapi.json`, a freshness test fails when the two differ, and every release tag carries it. Components keep the 60 names the clients use. The frozen Rust copy and its normalizer are gone (SOL-222).
- Production runs on soldi-api since 2026-12-02. `getsoldi.app` reaches it through soldi-web's Caddy over Railway's private network, and the Rust server stays idle as the rollback target (SOL-221).
- `scripts/parity-compare.mjs` compares every read path of soldi-api and the Rust server byte for byte on one database. On the staging snapshot it found 0 differences in 868 answers (SOL-220).

## 0.17.6

- `railway.json` fixes the Railway service config in the repo: Dockerfile builder, health check on `/api/health` with a 30 s timeout, restart on failure.
- Staging is up on Railway at `soldi-api-staging.up.railway.app`, on a PostgreSQL 18 restored from a production snapshot. The steps are in `docs/specs/cards/SOL-218.md`.

## 0.17.5

- The suite no longer depends on the day it runs: twelve tests that hard-coded calendar dates or read the database clock while the server reads `todaySaoPaulo()` now date everything from today, with every assertion kept. Same fixes as soldi-web SOL-232 and SOL-235.
- CI runs the suite once more with `SOLDI_TEST_CLOCK=1` and `SOLDI_TODAY=2028-02-29`, so a new date-bound test fails on its pull request. Details in `docs/specs/cards/SOL-240.md`.

## 0.17.4

- Stopping a bill (Parar) no longer loses a payment made at the same time: `PATCH /api/bills/{id}` runs in one transaction taking the settings row and the entries lock, in the same order as paying, so it waits for a pay ahead in flight. A pay queued behind a Parar that commits first now reads the stopped bill and answers 422 `bill-ended` instead of writing a month past its end (D35).
- The Rust server has the same race; see `docs/specs/cards/SOL-231.md`.

## 0.17.3

- Container image: a multi-stage `Dockerfile` on the same pinned `node:24-trixie-slim` base as soldi-web, running `node dist/server.js` as the non-root `node` user, with a `HEALTHCHECK` on `/api/health`. CI builds it and probes the health route against PostgreSQL.
- `scripts/release.sh prepare|ship` automates the release: version bump, CHANGELOG, gate, merge, PR to `main`, CI, tag and GitHub release.
- The Railway staging steps (environment, snapshot restore, variables, domain) are written in `docs/specs/cards/SOL-218.md`.

## 0.17.2

- Security pass (SOL-217). The Unicode trim no longer slows with the square of the input on long whitespace runs: one large sign-in body could stall the API before any rate limit. It is now a linear scan with exactly Rust's `char::is_whitespace` set, shared by every slice, so notes and category names also trim like Rust (U+FEFF kept, U+0085 trimmed).
- A forwarded client IP with characters outside visible ASCII falls back to the peer address, as Rust's `HeaderValue::to_str` does.
- CI runs `pnpm audit --prod --audit-level=high`.
- Findings, outcomes and the cards opened for deployment and post-cutover items are listed in `docs/specs/cards/SOL-217.md`.

## 0.17.1

- A wrong method on a known path answers an empty 405 with `Allow` in the Rust order (GET adds HEAD), a static segment wins over a parameter as in axum, and unknown paths answer a compressed 404 problem+json before the body is read.
- `application/*+json` bodies parse as JSON with axum's rule, and a body-less JSON request without a content type answers 400 after the path is checked, as in Rust.
- Ids are accepted in the hyphenated, simple, braced and URN forms, in any case, and normalized, through one shared `uuidInput`.
- Remaining differences (serde vs zod error texts, query vs body check order) are listed in `docs/specs/cards/SOL-227.md` for the SOL-220 parity run.

## 0.17.0

- Reports ported from the Rust server: `GET /api/reports/categories`, `/api/reports/savings` and `/api/reports/year`, with the same sums, shares (half to even), savings rules for resgates, cofrinhos and fatura payments, month notes, ordering and two or three queries per request.
- Every operation of the frozen contract is now served: `contract/pending.ts` is gone and the contract test requires all 48 operations to be generated and to match.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-216.md`.

## 0.16.0

- Cofrinhos ported from the Rust server: `GET /api/cofrinhos`, `GET /api/cofrinhos/{category_id}/movements` and `POST /api/cofrinhos/{category_id}/withdraw`, with the same balances, targets, next contributions, movement paging and resgate checks; a resgate is dated today or earlier and never takes a cofrinho below zero (D58), also under concurrent requests, with the same lock order (D57).
- The D57/D58 guard moved to `src/shared/db/cofrinhos.ts`, shared by settings, categories, transactions and cofrinhos.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-215.md`.

## 0.15.0

- Forecast ported from the Rust server: `GET /api/forecast` walks each day from today (or the opening date, when later) to the end of the eleventh month ahead, with the month view's running balance, landed unpaid bills and previsto, after growing open series, with the same four reads whatever the horizon.
- `horizonEnd` lives once in `src/shared/calendar`, shared by months and transactions.
- No deviations from the Rust server; see `docs/specs/cards/SOL-214.md`.

## 0.14.0

- Onboarding ported from the Rust server: `POST /api/onboarding` marks the user onboarded, applies the settings and inserts up to 50 bills in one transaction, answers 409 `already-onboarded` the second time (also under two concurrent requests) and names a refused bill field as `bills[i].<field>`.
- A wrong-shaped JSON body now names the unknown or missing key itself at any depth, as Rust's `wrong_shape` does, instead of the top-level key.

## 0.13.0

- Months ported from the Rust server: `GET /api/months/{month}`, `GET /api/months/{month}/faturas/{card_id}` and `PUT /api/months/{month}/note`, with the same days, running balance (one `GROUP BY date` query), projection, faturas with the D30a carry, unpaid bills and spending percentages.
- Percentages print `0.0`, never `-0.0`, for a value that rounds to zero, as `rust_decimal` does.
- Month pieces moved out of bills; pure calendar and money helpers live in `src/shared/calendar` and `src/shared/money`.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-213.md`; four Rust tests that depend on today's date were ported with pinned fixtures.

## 0.12.0

- Bills ported from the Rust server: `GET`/`POST /api/bills`, `PATCH`/`DELETE /api/bills/{id}`, `POST`/`DELETE /api/bills/{id}/pay` and `PUT`/`DELETE /api/bills/{id}/months/{month}`, covering contas fixas, parceladas and credit cards, pay and unpay, per-month amounts and skips, with the same checks, money strings, lock order and ledger rows.
- Every signed-in request catches up the bills auto-pay (D55), as `CurrentUser` does in Rust, after the write budget and without blocking an already caught-up user.
- Calendar and card/fatura helpers moved to `src/shared/calendar` and `src/shared/db/cards.ts`, shared by bills and transactions.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-212.md`; a race in Parar that Rust shares is tracked as its own card.

## 0.11.0

- Transaction series ported from the Rust server: repeats with monthly, weekly, yearly and daily steps, installments split toward zero with the rest on the last one, open-ended series that grow when read, resizing at the end, `scope=this|following|all` edits and deletes, and kind conversion, with the same date stepping, checks, lock order and all-or-nothing writes.
- The temporary 422 `series-not-ported` guard from 0.10.0 is gone.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-211.md`; a few tests wait for the cofrinhos, bills and months slices.

## 0.10.0

- Transactions ported from the Rust server for single entries: `GET`/`POST`/`DELETE /api/transactions`, `GET /api/transactions/count` and `PATCH`/`DELETE /api/transactions/{id}`, with the same filters, ordering, period delete, money strings, card and cofrinho rules, entry ceiling and lock order.
- Until SOL-211 ports series, any request that would start, grow or spread a series answers 422 `series-not-ported` before anything is written; the series validations themselves already answer as in Rust.
- The entry lock moved to `src/shared/db/locks.ts`, shared by transactions and cofrinhos.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-210.md`.

## 0.9.0

- Categories ported from the Rust server: `GET`/`POST /api/categories`, `PATCH`/`DELETE /api/categories/{id}` and `GET`/`PUT /api/categories/pins`, with the same kind rules, color palette, group and subcategory checks, ordering and problem+json answers.
- Deleting a cofrinho erases its deposits and resgates in the same transaction and lock order as in Rust, so the day's balance stays the same; a category with card entries keeps its kind (D28).
- The 41 default categories now come from `categories/domain.ts`; sign-up still seeds them in its own transaction. `checkMoney` moved to `shared/money`.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-209.md` (ids must be hyphenated UUIDs; a few month assertions come back with SOL-213).

## 0.8.0

- Settings ported from the Rust server: `GET`/`PATCH /api/settings` and `GET /api/settings/daily-estimate-suggestion`, with the same field checks and order, money as strings with at most two places, `null` on a field that cannot be cleared read as absent, and unknown fields refused.
- The daily-estimate suggestion uses the same window (three months back, never before the opening date, at least 28 days) and rounds half to even (D7), with "today" in São Paulo (D13).
- A settings change that would take any cofrinho below zero is refused (D58), checked under the same row lock and transaction as in Rust.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-208.md` (among them, `_` digit separators in money strings answer 422).

## 0.7.0

- Account deletion ported from the Rust server: `DELETE /api/me` checks the current password (or the dummy hash when none is stored), deletes the user and, through the foreign-key cascades, every row they own in one statement, and answers 204 with an expired session cookie. A password changed since the check deletes nothing. It spends the password-change budget and stays exempt from the spent write budget, as in Rust.
- `POST /api/onboarding` moved to SOL-229, after the settings, categories and bills slices it depends on. Deviations are listed in `docs/specs/cards/SOL-207.md`.

## 0.6.0

- Password reset and e-mail verification ported from the Rust server: `POST /api/auth/password-reset`, `/password-reset/confirm`, `POST /api/me/email-verification` and `POST /api/auth/email-verification/confirm`, with the same one-hour reset and 24-hour verification links, single-use tokens stored only as SHA-256 hashes, the 15-minute quiet window between reset mails and the same rate-limit budgets.
- Confirming a reset sets the password, verifies the e-mail and ends every session, trusted device and pending link of the user; changing the password in the account voids pending reset links.
- Mail goes through Resend over `fetch` with the Rust templates, or to the log (link only, never the address) on a local run without `RESEND_API_KEY`; a hosted run must set `SOLDI_PUBLIC_URL` and a Resend key or the server refuses to start. Requests answer 202 at once and send in the background; a failed delivery is logged and reported without the address.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-206.md`.

## 0.5.0

- Auth slice ported from the Rust server: `POST /api/auth/sign-up`, `sign-in`, `sign-out`, `sign-out-everywhere`, `GET /api/auth/me`, `POST /api/me/tour-seen`, `PATCH /api/me` and `POST /api/me/password`, with the same `__Host-soldi_session` (30 days) and `__Host-soldi_device` (180 days) cookies, SHA-256 session token hashes and argon2id (m=19456, t=2, p=1) hashes, so users and sessions written by either server work on the other.
- Sign-in limits per IP, per e-mail and IP, and per e-mail unless the device is trusted; unknown e-mails are checked against a dummy hash (D41). Sign-up seeds settings and the 41 default categories in its transaction.
- `CurrentUser` resolves the session before the body is read and spends the write budget (D42); cross-site browser writes answer 403. One rate limiter is shared by the whole app.
- Deviations from the Rust server are listed in `docs/specs/cards/SOL-205.md` (the bills auto-pay catch-up in `CurrentUser` waits for SOL-212).

## 0.4.1

- Every test lives in its module's `__tests__/unit` (pure) or `__tests__/integration` (database or app) folder, and each shared module is a folder; `pnpm test:unit` and `pnpm test:integration` run each layer, and a guard test fails on any loose `*.test.ts`.
- The drift check tests (`db/`) now run in the suite; the old include never matched them.

## 0.4.0

- Errors answer RFC 7807 problem+json with the Rust server's `type`, `title`, `status`, `detail` and `errors`; zod validation, malformed JSON, oversized bodies and database errors (constraints, row not found, pool timeout as 503 Busy with `Retry-After`) map as `error.rs` and `extract.rs` do. Unknown routes answer a problem+json 404.
- Security headers and the `/api` CSP as the Rust server sets them, a 30-second timeout answering 503, and response compression.
- In-memory windowed rate limiter ported from `limits.rs` (budgets, eviction, sweep, client IP keys); wired to routes from SOL-205 on.
- Sentry without personal, money or cause data (D38, D42), events named after the route template; internal errors log their category at error and the cause only at warn.
- `todaySaoPaulo()` (D13), with `SOLDI_TODAY` honored only when `SOLDI_TEST_CLOCK=1`; `roundMoney` rounds half to even (D7).
- Known parity gaps tracked in SOL-227.

## 0.3.0

- Frozen contract: `contract/openapi.json` is a copy of soldi-web's `web/openapi.json` (36 paths, 48 operations).
- Routes declare zod schemas (`fastify-type-provider-zod`); `@fastify/swagger` serves the generated OpenAPI 3.1 document at `/api/openapi.json` and `@fastify/swagger-ui` serves `/api/docs`.
- Contract test: every contract operation is generated or pending; generated operations match the contract on parameters, request body, status codes and response shapes, with `$ref`s resolved and emitter-only differences normalized. `GET /api/health` is the first ported operation; 47 stay pending.

## 0.2.0

- `src/shared/db/schema.ts` pulled with `pnpm db:pull` from a database migrated by soldi-web's 35 sqlx migrations, vendored in `db/migrations/`; numeric columns stay strings.
- Vitest builds one migrated `soldi_template` per run and clones a database per test file (`createTestDatabase()`).
- Drift check: a test asserts the schema matches the migrated database, and the `drift` workflow (also daily) fails when the vendored migrations differ from soldi-web's.

## 0.1.0

- Scaffold: Fastify 5, Drizzle over `pg`, zod-parsed environment, Vitest with MSW and coverage thresholds, Biome, CI with PostgreSQL.
- `GET /api/health` answers `{ "status": "ok", "version" }` after a `SELECT 1`, as the Rust server does.
