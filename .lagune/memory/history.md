# Lagune History

## Closed findings

### Unicode trim that can hang on crafted whitespace

- **Classification:** High
- **Category:** Regular expression denial of service (CWE-1333)
- **What it is:** the helper that trims Unicode whitespace from both ends of a text (ported from Rust's `str::trim`) is a regular expression whose end-anchored branch rescans the same whitespace run from every starting position. It runs on the sign-in and password-reset e-mail before any rate limit, on every `Cookie` header pair of every signed-in request, on account names and on bill names. The bills slice carries its own copy of the same pattern.
- **Closed:** 2026-12-02

### Trailing-slash strip on the public URL setting

- **Classification:** Medium
- **Category:** Regular expression denial of service (CWE-1333)
- **What it is:** the start-up helper that removes trailing slashes from `SOLDI_PUBLIC_URL` uses an end-anchored repetition that is quadratic on a value with many interior slashes.
- **Closed:** 2026-12-02

### Dependency advisories are not checked in CI

- **Classification:** Medium
- **Category:** Use of components with known vulnerabilities, unchecked (CWE-1395)
- **What it is:** CI installs from the frozen lockfile with actions pinned by digest, but no step checks the resolved packages for known advisories. Today `pnpm audit --prod` finds nothing; the full audit finds one moderate advisory in `esbuild` 0.18, reached only through the dev tool `drizzle-kit` (GHSA-67mh-4wv8-2f99, its development server answering any website).
- **Closed:** 2026-12-02
