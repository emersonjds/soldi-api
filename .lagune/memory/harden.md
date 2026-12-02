# soldi-api Hardening Record

- **Scope:** all plan fixes
- **Hardened:** 2026-12-02

## Applied

### Unicode trim that can hang on crafted whitespace

- **Status:** Applied
- **What changed:** the trim helper now walks inward from each end and drops Unicode `White_Space` characters one at a time, so its work grows with the length of the text instead of its square; the bills domain dropped its own copy and uses the same helper. The output is the same for every input, so no answer changes. Two regression tests feed a name and a cookie with a 100,000-space inner run and require the answer in under half a second (the old pattern took 5 to 13 seconds there).
- **Where:** the `trim` function of the auth domain, which sign-in, password reset, `normalizeEmail`, `checkName`, `displayName` and the cookie reader all call, and the bill name check in the bills domain, which now imports it.
- **Verdict:** Pending

### Trailing-slash strip on the public URL setting

- **Status:** Applied
- **What changed:** trailing slashes are dropped by a loop from the end of the value instead of an end-anchored repetition; a regression test checks a value with 100,000 inner slashes in under half a second and the result unchanged.
- **Where:** the `publicUrl` function of the mail module.
- **Verdict:** Pending

### Dependency advisories are not checked in CI

- **Status:** Applied
- **What changed:** CI runs `pnpm audit --prod` right after the frozen install, so a known advisory in a runtime package fails the build. It passes today; the dev-only esbuild advisory under `drizzle-kit` stays out of scope as the plan accepted.
- **Where:** the `check` job of the CI workflow.
- **Verdict:** Pending

## Remaining

- Client address and HTTPS taken from proxy headers: no code change by design (the header reading is the Rust contract); the Caddy and private-network requirement is carded as SOL-236 for SOL-218/SOL-219, with the SOL-220 parity assertion.
- No time limit for a slow request to arrive: carded as SOL-237, to apply after the cutover because a slow client would get a 408 the Rust server does not send.
- Authenticated JSON answers carry no cache directive: carded as SOL-238, to apply after the cutover because it adds a header the Rust server does not send.
- Series lock keyed by the series id alone: accepted by the plan; the lock name must equal the Rust server's while both write the same database. Revisit after SOL-223.
- Internal error causes written to the server log: accepted by the plan under decision D42.
- Reset and verification links printed to the log without a mail key: accepted by the plan; the fail-closed mailer start-up is the control.
