# soldi-api Defense Plan

- **Scope:** all findings of the detect map
- **Planned:** 2026-12-02

## Fixes

### Unicode trim that can hang on crafted whitespace

- **Category:** Regular expression denial of service (CWE-1333)
- **CVSS:** CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:H/SC:N/SI:N/SA:N (8.7, High)
- **Priority:** High
- **Why this priority:** anyone on the internet reaches it through sign-in with no account and before any rate limit, and the one Node process that serves every user stalls; requirements stay High because the API is the whole product.
- **Upholds:** VII. All input is untrusted until validated, V. Guessing and abuse always have a budget, and the budget is not a weapon, XII. The cutover is invisible, so a security change never silently changes the contract
- **Fix:** replace the regular expression with a linear scan that drops Unicode `White_Space` code points from each end (the same set Rust's `str::trim` uses), and make the bills domain reuse that one helper instead of its own copy. The output stays identical for every input, so no status, body or limit changes.
- **References:** [CWE-1333: Inefficient Regular Expression Complexity](https://cwe.mitre.org/data/definitions/1333.html), [OWASP ReDoS](https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS)

### Trailing-slash strip on the public URL setting

- **Category:** Regular expression denial of service (CWE-1333)
- **CVSS:** CVSS:4.0/AV:L/AC:L/AT:N/PR:H/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N (4.6, Medium)
- **Priority:** Medium
- **Why this priority:** only the operator who sets the environment can reach it, once at boot, and the worst outcome is a slow start.
- **Upholds:** VII. All input is untrusted until validated
- **Fix:** strip trailing slashes with a linear loop over the end of the string instead of the end-anchored repetition; the resulting URL is unchanged.
- **References:** [CWE-1333: Inefficient Regular Expression Complexity](https://cwe.mitre.org/data/definitions/1333.html)

### Client address and HTTPS taken from proxy headers

- **Category:** Trust in forwarded client headers (CWE-348), sensitive cookie without `Secure` (CWE-614)
- **CVSS:** CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:L/VI:L/VA:L/SC:N/SI:N/SA:N (6.3, Medium)
- **Priority:** Medium
- **Why this priority:** the code matches the Rust server and is safe behind Railway's edge today; it turns into a lockout or a weaker cookie only if the SOL-219 Caddy hop rewrites the headers, a deployment condition that has not happened yet.
- **Upholds:** V. Guessing and abuse always have a budget, and the budget is not a weapon, II. Identity rides only on a server-side session, XII. The cutover is invisible, so a security change never silently changes the contract
- **Fix:** no code change in soldi-api (the header reading is the contract the Rust server has). Card the deployment requirement for SOL-218/SOL-219: Caddy in front of soldi-api must append the address of the client it received from Railway's edge as the last `X-Forwarded-For` entry (trusting Railway's edge as its proxy) and forward `X-Forwarded-Proto: https`, soldi-api must be reachable only over the private network, and the parity run (SOL-220) must assert `__Host-soldi_session` with `Secure` and per-client sign-in budgets through the real chain.
- **References:** [CWE-348: Use of Less Trusted Source](https://cwe.mitre.org/data/definitions/348.html), [CWE-614: Sensitive Cookie in HTTPS Session Without 'Secure' Attribute](https://cwe.mitre.org/data/definitions/614.html)

### No time limit for a slow request to arrive

- **Category:** Uncontrolled resource consumption, slow request (CWE-400)
- **CVSS:** CVSS:4.0/AV:N/AC:L/AT:P/PR:N/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N (6.3, Medium)
- **Priority:** Medium
- **Why this priority:** Railway's edge proxy absorbs slow clients before they reach the process, so an attacker needs a path that skips the edge; the impact is degraded availability, not data.
- **Upholds:** V. Guessing and abuse always have a budget, and the budget is not a weapon, XII. The cutover is invisible, so a security change never silently changes the contract
- **Fix:** set a request timeout on the Fastify server (headers and body must arrive within a bound, such as 30 seconds). A slow client would then get a 408 where the Rust server's behavior differs, so this is carded for after the cutover rather than applied now.
- **References:** [CWE-400: Uncontrolled Resource Consumption](https://cwe.mitre.org/data/definitions/400.html)

### Dependency advisories are not checked in CI

- **Category:** Use of components with known vulnerabilities, unchecked (CWE-1395)
- **CVSS:** CVSS:4.0/AV:N/AC:H/AT:P/PR:N/UI:N/VC:L/VI:L/VA:L/SC:N/SI:N/SA:N (6.3, Medium)
- **Priority:** Medium
- **Why this priority:** no runtime package carries a known advisory today, so the exposure waits on a future advisory; when one lands, it ships to an internet-facing API holding finances.
- **Upholds:** XIII. Dependencies and the delivery pipeline are pinned and watched
- **Fix:** add a CI step that runs `pnpm audit --prod` and fails on any advisory in a runtime package. The dev-only esbuild advisory reached through `drizzle-kit` is accepted: it needs esbuild's development server, which `drizzle-kit pull` never starts, and it never ships.
- **References:** [CWE-1395: Dependency on Vulnerable Third-Party Component](https://cwe.mitre.org/data/definitions/1395.html), [OWASP A06:2021 Vulnerable and Outdated Components](https://owasp.org/Top10/A06_2021-Vulnerable_and_Outdated_Components/)

### Series lock keyed by the series id alone

- **Category:** Shared lock across tenants (CWE-667)
- **CVSS:** CVSS:4.0/AV:N/AC:H/AT:P/PR:L/UI:N/VC:N/VI:N/VA:L/SC:N/SI:N/SA:N (2.3, Low)
- **Priority:** Low
- **Why this priority:** an attacker needs an account and another person's random series id, which no answer reveals, and gains only a short wait.
- **Upholds:** I. Each user's money data is theirs alone
- **Fix:** accept as is; the lock name equals the Rust server's (`hashtextextended(series_id)`), and changing it while both servers share the database would let them edit one series at once. Revisit after SOL-223, when only soldi-api writes.

### Internal error causes written to the server log

- **Category:** Sensitive information in a log file (CWE-532)
- **CVSS:** CVSS:4.0/AV:N/AC:H/AT:P/PR:H/UI:N/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N (2.1, Low)
- **Priority:** Low
- **Why this priority:** only people with access to the Railway log read it, inputs are validated before most queries, and Sentry never receives the cause.
- **Upholds:** IX. Personal and money data never leak through errors, logs or monitoring
- **Fix:** accept as is; decision D42 keeps the cause at WARN in the Railway log on purpose, as the Rust server does.

### Authenticated JSON answers carry no cache directive

- **Category:** Browser cache holding sensitive data (CWE-525)
- **CVSS:** CVSS:4.0/AV:L/AC:H/AT:P/PR:N/UI:P/VC:L/VI:N/VA:N/SC:N/SI:N/SA:N (2.0, Low)
- **Priority:** Low
- **Why this priority:** it needs physical or shared access to the browser after sign-out, and without validators the answers are not heuristically cached.
- **Upholds:** XI. Every API answer tells the browser how to treat it, XII. The cutover is invisible, so a security change never silently changes the contract
- **Fix:** send `Cache-Control: no-store` on every `/api` answer except the health and docs routes. It adds a header the Rust server does not send, so it is carded for after the cutover.
- **References:** [CWE-525: Use of Web Browser Cache Containing Sensitive Information](https://cwe.mitre.org/data/definitions/525.html)

### Reset and verification links printed to the log without a mail key

- **Category:** Sensitive information in a log file (CWE-532)
- **CVSS:** CVSS:4.0/AV:L/AC:H/AT:P/PR:H/UI:N/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N (1.8, Low)
- **Priority:** Low
- **Why this priority:** start-up refuses a hosted URL without the mail key, so the link reaches only a developer's own terminal on localhost.
- **Upholds:** IV. Reset and verification links are short-lived, single-use secrets, X. Secrets live only in the environment, and a hosted run fails closed without them
- **Fix:** accept as is; the fail-closed check in the mailer is the control, and local development needs the link to sign in.

## Open questions

- Whether soldi-api gets its own public Railway domain (SOL-218): the plan for `Client address and HTTPS taken from proxy headers` assumes it is private behind Caddy.
- The production image user (SOL-218): no Dockerfile exists yet, so charter XIII's non-root rule is checked there.
