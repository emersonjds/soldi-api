# soldi-api Detect Map

- **Scope:** full project scan (`src/`, `test/` harness, CI workflows, manifests and lockfile), read against the Rust server it replaces
- **Mapped:** 2026-12-02

## Findings

### Unicode trim that can hang on crafted whitespace

- **What it is:** the helper that trims Unicode whitespace from both ends of a text (ported from Rust's `str::trim`) is a regular expression whose end-anchored branch rescans the same whitespace run from every starting position. It runs on the sign-in and password-reset e-mail before any rate limit, on every `Cookie` header pair of every signed-in request, on account names and on bill names. The bills slice carries its own copy of the same pattern.
- **Why it matters:** a text made of one character, a long run of spaces and another character takes time that grows with the square of its length: measured locally, 80,000 spaces take 3.2 seconds, and a 2 MB request body holds about a million. Node runs every request on one thread, so one unauthenticated sign-in request can freeze the whole API for every user for minutes, and a handful keeps it down.
- **Evidence:** the `trim` function of the auth domain (called by the sign-in and password-reset routes, `normalizeEmail`, `checkName`, `displayName` and the cookie reader behind `sessionToken` and `deviceToken`), and the private `trim` of the bills domain used by `checkName` for bill names.

### Trailing-slash strip on the public URL setting

- **What it is:** the start-up helper that removes trailing slashes from `SOLDI_PUBLIC_URL` uses an end-anchored repetition that is quadratic on a value with many interior slashes.
- **Why it matters:** only the operator sets this value, once at boot, so nobody outside can reach it; it still counts as an unsafe pattern and a malformed setting could stall start-up.
- **Evidence:** the `publicUrl` function of the mail module, called from the server wiring.

### Client address and HTTPS taken from proxy headers

- **What it is:** the rate limiter keys every sign-in, sign-up, reset and verification budget by the last address in `X-Forwarded-For` (falling back to the socket peer), and the session and device cookies get their `__Host-` name and `Secure` flag only when `X-Forwarded-Proto` says `https`. Today Railway's edge sets both headers in front of the API. After SOL-219 the browser reaches the API through soldi-web's Caddy over the private network, so Caddy becomes the hop that writes these headers.
- **Why it matters:** if the proxy in front replaces `X-Forwarded-For` with its own peer address, every person shares one address key and twenty bad sign-ins anywhere lock everybody out of signing in; if it sends `X-Forwarded-Proto: http`, sessions are issued as plain `soldi_session` cookies without `Secure`, and if it forwards a client-written `X-Forwarded-For` unchanged, an attacker picks a fresh key per request and the address budgets stop counting.
- **Evidence:** `clientIp` in the limits module (used by every auth route), and `isHttps`, `sessionToken`, `deviceToken` and the cookie builders in the auth domain.

### Authenticated JSON answers carry no cache directive

- **What it is:** API answers that hold a person's balances, entries and profile are sent without `Cache-Control: no-store`, exactly as the Rust server sends them.
- **Why it matters:** a browser, a shared device or an intermediate cache may keep a copy of someone's finances after sign-out; the API sends no `ETag` or `Last-Modified`, which keeps heuristic caching off in practice, so the exposure is small.
- **Evidence:** the `setSecurityHeaders` send hook, which sets the D40 headers on every answer and no cache header.

### Reset and verification links printed to the log without a mail key

- **What it is:** with no `RESEND_API_KEY` the mailer writes the reset or verification link, token included, to the log instead of sending it. The mailer refuses to start without the key unless the public URL is `http://localhost` or `http://127.0.0.1`.
- **Why it matters:** a log that holds a live reset link hands the account to whoever reads it; the fail-closed start-up keeps this to local runs.
- **Evidence:** `mailerFromEnv` and the `log` branch of `deliver` in the mail module.

### Internal error causes written to the server log

- **What it is:** a database, mail or unexpected error answers the generic 500 problem, sends only `internal error: <category>` to Sentry, and writes the cause text (the PostgreSQL or HTTP client message) to the log at WARN, as decision D42 describes.
- **Why it matters:** PostgreSQL messages can quote a rejected value, so a cause line may carry a fragment of user input in the Railway log; Sentry never receives it.
- **Evidence:** `logCause` and `sendProblem` in the problem module, and `reportError` in the observability module.

### No time limit for a slow request to arrive

- **What it is:** the Fastify server keeps its default of no request timeout: a client may take as long as it likes to send headers and body. Handlers are capped at 30 seconds once they start.
- **Why it matters:** many deliberately slow connections can hold sockets and memory open; Railway's edge proxy buffers and times out client connections before they reach the process, which absorbs this today.
- **Evidence:** the `Fastify(...)` options in `buildApp`.

### Dependency advisories are not checked in CI

- **What it is:** CI installs from the frozen lockfile with actions pinned by digest, but no step checks the resolved packages for known advisories. Today `pnpm audit --prod` finds nothing; the full audit finds one moderate advisory in `esbuild` 0.18, reached only through the dev tool `drizzle-kit` (GHSA-67mh-4wv8-2f99, its development server answering any website).
- **Why it matters:** a runtime package that gains a known hole would ship unnoticed until someone runs the audit by hand. The esbuild advisory needs esbuild's `serve` mode, which `drizzle-kit pull` never starts, and the package never ships to production.
- **Evidence:** the CI workflow's job steps, and `drizzle-kit` in the dev dependencies.

### Series lock keyed by the series id alone

- **What it is:** editing or growing a repeating series takes a PostgreSQL advisory lock named by the series id, without the owner in the key; every query inside the lock is scoped by the owner.
- **Why it matters:** another account that knew a series id could only make one edit wait for another; no data crosses accounts, and series ids are random UUIDs never shown to other accounts.
- **Evidence:** `lockSeries` in the transactions repository.

## Applied specializations

- regex: `Unicode trim that can hang on crafted whitespace`, `Trailing-slash strip on the public URL setting` (the content-type pattern of the JSON parser reads `safe`).
- javascript: `Unicode trim that can hang on crafted whitespace` (event-loop blocking), `No time limit for a slow request to arrive`; prototype poisoning is refused by Fastify's JSON parser on both registered content types, and no `eval`, `child_process` or dynamic import exists.
- interpreter: no dynamic-execution sink found by the checker or by reading.
- dependency: `Dependency advisories are not checked in CI`.
- sql: every query is a Drizzle builder or a `sql` tagged template with bound values, no `sql.raw`; every repository query of a signed-in caller filters by the session's user id (confirmed function by function); `Series lock keyed by the series id alone`.
- access-control: sessions are 256-bit random tokens stored as SHA-256, resolved with an expiry check; password change, reset, sign-out-everywhere and deletion revoke sessions and devices; account changes confirm the current password; no finding beyond the ones above.
- credential-endpoint: sign-in, sign-up, reset and verification spend the D39, D41 and D42 budgets equal to `limits.rs`; unknown e-mail and wrong password do the same argon2 work; `Client address and HTTPS taken from proxy headers`.
- http-request: cross-site writes refused by `Sec-Fetch-Site` and `Origin`, no CORS (the cors checker found no allowlist), JSON content type required; `Client address and HTTPS taken from proxy headers`.
- crypto: the checker found no weak primitive; tokens come from `crypto.randomBytes(32)`, passwords from argon2id.
- secrets: `Reset and verification links printed to the log without a mail key`; the DSN literals the checker lists are the local compose defaults of `drizzle.config.ts` and the test harness.
- network: the only outbound request is the fixed Resend URL (`safe`); no destination comes from input.
- transport: HSTS on every answer; TLS ends at Railway's edge; `Client address and HTTPS taken from proxy headers`.
- browser: the D40 Content Security Policy, frame denial and nosniff on every answer; `Authenticated JSON answers carry no cache directive`.
- container: the compose file runs only the development PostgreSQL, bound to 127.0.0.1.

Skipped, context absent: path (no file read from input), upload (no multipart or file body), federation (no JWT, OAuth or SAML), api-endpoint (REST only, no GraphQL, gRPC or WebSocket), payment (no gateway), xml (no XML parser), csv (no CSV export), serverless (a long-running process).

## Not determined

- Whether soldi-api gets a public Railway domain of its own after SOL-218, or is reachable only from soldi-web's Caddy over the private network; the trust in the last `X-Forwarded-For` hop depends on it.
- The user the production image runs as: soldi-api has no Dockerfile yet, and the build Railway uses is decided in SOL-218.
