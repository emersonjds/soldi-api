# soldi-api Security Charter

## Principles

### I. Each user's money data is theirs alone

Every read and every write MUST be scoped to the user of the current session, taken from the session and never from the request body, path or query. Every repository query MUST take the session's `userId` and filter by it, including the lookups that check a referenced row (a category, a bill, a card, a cofrinho) before linking to it. Never add an endpoint that reads or writes across users, and always answer "not found" for a row the caller does not own.

- Why: Soldi holds people's income, bills, card spending and savings. One query that forgets the owner, or one id an attacker can swap, exposes or rewrites another person's finances.

### II. Identity rides only on a server-side session

Always identify a signed-in user by an opaque random session token of at least 256 bits, stored only as its SHA-256 hash, sent only in an `HttpOnly`, `Secure`, `SameSite=Lax` host-only (`__Host-`) cookie, and revocable by deleting its row. Never put a session, device or reset token in a response body, a URL query string or a log. Changing or resetting a password and deleting the account MUST end the other sessions and every trusted device.

- Why: a stolen or guessable session is a full account takeover. Hashing the stored token means a database leak does not hand out live sessions, and revocation lets a user cut off a lost device.

### III. Passwords are never recoverable and sign-in never reveals an account

Always hash passwords with argon2id at the parameters every stored hash already has (m=19456, t=2, p=1), or stronger ones that still verify those hashes, and never store, log or return them. Sign-in and password-reset requests MUST spend the same work and give the same answer for an unknown e-mail and a wrong password. Any action that changes or deletes an account MUST confirm the current password, unless it is a password reset proven by a reset link. Sign-up's `409 email-taken` is the one recorded waiver (decision D41): it MUST stay behind the sign-up budgets and do the same hashing work before it answers.

- Why: weak or fast hashes turn a database leak into every user's password, and different answers or timings tell an attacker which e-mails have accounts.

### IV. Reset and verification links are short-lived, single-use secrets

Always generate reset and e-mail verification tokens from a secure random source (at least 256 bits), store only their hash, expire them (one hour for a reset, one day for a verification), spend them in a single use, and void every older link when a new one is issued or the password changes. Always carry the token in the URL fragment of the mailed link so it never reaches server logs, the Referer header or monitoring.

- Why: a reset link is a password in disguise. A long-lived, reusable or logged link lets whoever sees it take the account.

### V. Guessing and abuse always have a budget, and the budget is not a weapon

Always rate limit every endpoint that checks a password, creates an account or sends an e-mail, by client address and by target account, and spend the per-account write budget on every signed-in write (decisions D39, D41, D42). The limiter MUST stay bounded in memory, MUST NOT let one attacker lock other people out of signing in or recovering their account, and MUST NOT fail closed for everyone when it is flooded. The client address MUST come only from a proxy header the deployment controls, never from a header any client can forge. An account MUST stay bounded in how many rows of any kind it can create, and one signed-in request, reads included, MUST cost a bounded number of queries and a bounded amount of computation whatever the account has stored.

- Why: without a budget, passwords are guessed and inboxes are flooded; with a careless budget, the protection itself becomes a way to deny service to a victim or to every user.

### VI. Browser writes come only from Soldi's own origin

Always refuse a state-changing request that a browser sends from another site, and never enable CORS for the API. The session cookie MUST stay `SameSite=Lax` or stricter.

- Why: a cross-site form or script could otherwise make a signed-in user's browser create, edit or delete their entries, or sign them into an attacker's account.

### VII. All input is untrusted until validated

Always validate every field at the API boundary with its zod schema (type, length, range, format, no NUL characters), bound body size and list sizes, and reject malformed ids before they reach the database. Always pass values to the database as bound parameters through Drizzle and never build SQL from request strings. Always escape user-supplied text placed in HTML, including e-mails.

- Why: unchecked input is how injection, oversized payloads and malformed data reach the database or a victim's inbox.

### VIII. Money is exact

Always store and compute amounts as `NUMERIC(12,2)` read in string mode and `decimal.js`, round half-even at two places, carry them as strings in JSON, and never let a JavaScript `Number` touch an amount.

- Why: rounding drift silently corrupts balances and projections, and a user can no longer trust what the product shows.

### IX. Personal and money data never leak through errors, logs or monitoring

Never send amounts, e-mails, names, notes, tokens, cookies, request bodies or user ids to logs, error responses or Sentry (decision D38). Server errors MUST answer with a generic problem body while the cause stays in the server's own log at a level Sentry does not forward. Monitoring MUST strip request data, user data and breadcrumbs before an event leaves, and MUST report only server errors, never 4xx.

- Why: logs and error trackers are read by more people and kept longer than the database; a leak there exposes users' finances and identities without anyone breaking in.

### X. Secrets live only in the environment, and a hosted run fails closed without them

Never commit a secret (API keys, database URLs, DSNs with credentials, test account passwords). Always load secrets from the environment, and a hosted run MUST refuse to start when a required secret or setting is missing or blank rather than fall back to an unsafe default (such as printing reset links to a log).

- Why: a secret in git history is permanent, and a silent fallback quietly exposes users in production.

### XI. Every API answer tells the browser how to treat it

Always send the security headers on every API response (no MIME sniffing, frame denial, a strict referrer policy, `Permissions-Policy`, and the JSON Content Security Policy `default-src 'none'; frame-ancestors 'none'` of decision D40), and never answer an authenticated response in a way a shared cache may store.

- Why: a JSON answer a browser sniffs as HTML, frames, or caches for the next person turns one response into a script injection or a data leak; headers are the safety net when another control slips.

### XII. A contract change is written down, and never holds back a security fix

Always record a security change that alters a status code, body, header, cookie or budget in the card spec, the OpenAPI contract and the changelog, and keep it working for the published web and mobile clients or ship their change with it. The behaviour of the retired Rust server MUST NOT be a reason to keep a weakness: since the cutover of 2026-12-02 soldi-api is the only writer in production.

- Why: soldi-web and soldi-app read this contract, so a silent change breaks people who are already registered, but waiting for parity with a server that no longer runs leaves a known hole open for nothing.

### XIII. Dependencies and the delivery pipeline are pinned and watched

Always pin dependencies to exact versions, install from the frozen pnpm lockfile, pin CI actions by digest, run the production image as a non-root user, and check dependencies for known advisories (`pnpm audit`) before a release. Never ship a build or test tool as a runtime dependency.

- Why: most breaches through software arrive in someone else's code; pinning stops silent swaps, and checking advisories catches known holes before users meet them.

## Baseline discipline

Lagune holds this charter, every principle, every time. A principle is not suspended because a control looks small, familiar, or unlikely to be hit. This is not a judgement call.

### Only the controls the project needs

Lagune recommends and applies only the controls this project's context calls for. A control the project does not need is never added for completeness, and a generic checklist is not thoroughness. Every later phase acts on what the system actually does, never on what it might hypothetically do.

- Why: effort spent on risks the project does not have buries the risks it does have. Fewer, right-sized controls are easier to apply, prove, and keep true than a checklist no one finishes.

### Prefer the simplest vetted control

When a control is needed, reach for the safest option already proven, in order: a control this project already has, then a platform or framework built-in, then a well-maintained vetted library, and only then custom code. Never hand-roll a security primitive (cryptography, escaping, authentication, sessions) that a vetted standard already provides. A new dependency is new attack surface, justified and not assumed. Code, an endpoint, or a feature the project does not use is attack surface too, so removing it is itself a control.

- Why: hand-rolled security is where subtle, unaudited bugs live, and a second control duplicating an existing one is the one that gets forgotten and drifts. Boring, standard controls are easier to audit and harder to get wrong, and less surface is less to defend.

### When a control seems skippable

A control is held even when a reason to skip it feels reasonable:

- "Too small to need a control": small gaps are where breaches start.
- "Already handled elsewhere": assumed coverage is exactly how gaps hide.
- "Unlikely to be hit": attackers target the path no one is watching.
- "It works, ship it": working and safe are different claims, and the charter requires both.

## Governance

- This charter guides every security decision in each Lagune phase, and every change to it is reviewed and approved by the maintainer (Emerson Silva). Product and architecture decisions that touch a principle are recorded in `soldi-web/docs/specs/decisions.md`, and a decision that conflicts with a principle amends this charter first.
- It was derived from soldi-web's charter (v1.0.0, 2026-11-14), the soldi-api design spec and decisions D38 to D42 and D62 without a live session with the owner; the assumptions are listed in `docs/specs/cards/SOL-217.md` and the owner may amend any of them.
- It holds only what a deterministic check cannot capture, so it never repeats a control that linters or automated tools already enforce (TypeScript strict, Biome, the contract test, the layout test, the coverage gate).
- Version 2.0.0 (2026-12-23, SOL-276) redefined principle XII after the cutover and widened principle V to reads and to every kind of row; assumed without a live session with the owner.
- Amendments follow semantic versioning: MAJOR when a principle is removed or redefined, MINOR when one is added or materially expanded, PATCH for wording.

Version: 2.0.0 | Ratified: 2026-12-02
