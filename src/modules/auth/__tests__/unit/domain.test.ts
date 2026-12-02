import type { IncomingHttpHeaders } from "node:http";
import { describe, expect, it } from "vitest";

import { trim } from "../../../../shared/http/problem.ts";

import {
  checkName,
  checkPassword,
  deviceCookie,
  deviceToken,
  displayName,
  dummyPasswordHash,
  expiredSessionCookie,
  hashPassword,
  hashToken,
  isCrossSiteWrite,
  isHttps,
  newSecret,
  normalizeEmail,
  SESSION_COOKIE,
  sessionCookie,
  sessionToken,
  verifyPassword,
} from "../../domain.ts";

// Computed by OpenSSL's ARGON2ID KDF with the Rust `Argon2::default()` parameters, encoded as the
// `password-hash` crate writes PHC strings; the password is "correct horse".
const RUST_PHC_FIXTURE =
  "$argon2id$v=19$m=19456,t=2,p=1$c29sZGktcnVzdC1maXh0dQ$bu3c+nlckPihuEJg4Ip1ZbHSOn2Hk+WgeCVsrslyMRM";

const headers = (pairs: Record<string, string>): IncomingHttpHeaders => pairs;

describe("auth domain", () => {
  it("email_is_trimmed_and_lowercased", () => {
    expect(normalizeEmail("  Ana@Example.COM ")).toBe("ana@example.com");
  });

  it("email_needs_one_at_no_spaces_and_a_dotted_domain", () => {
    for (const email of [
      "ana.example.com",
      "ana@localhost",
      "@example.com",
      "a@b@c.com",
      "a b@x.y",
      "a@b.",
      "a@.b",
      "a@b..c",
      "a\0@b.c",
    ]) {
      expect(() => normalizeEmail(email), email).toThrow();
    }
    expect(() => normalizeEmail(`${"a".repeat(250)}@example.com`)).toThrow();
    expect(normalizeEmail("a.b@mail.x.io")).toBe("a.b@mail.x.io");
  });

  it("password_has_8_to_128_characters", () => {
    expect(() => checkPassword("1234567")).toThrow();
    expect(() => checkPassword("12345678")).not.toThrow();
    expect(() => checkPassword("x".repeat(128))).not.toThrow();
    expect(() => checkPassword("x".repeat(129))).toThrow();
    expect(() => checkPassword("ááááááá")).toThrow();
  });

  it("name_is_trimmed_or_taken_from_the_email", () => {
    expect(displayName("  Ana ", "x@y.z")).toBe("Ana");
    expect(displayName(undefined, "ana.souza@y.z")).toBe("ana.souza");
    expect(displayName("   ", "bia@y.z")).toBe("bia");
    expect(() => displayName("x".repeat(101), "x@y.z")).toThrow();
    expect(() => displayName("a\0", "x@y.z")).toThrow();
    expect([...displayName(undefined, `${"a".repeat(150)}@y.z`)]).toHaveLength(100);
  });

  it("a_new_name_is_trimmed_with_1_to_60_characters", () => {
    expect(checkName("  Ana Souza ")).toBe("Ana Souza");
    expect(checkName("á".repeat(60))).toBe("á".repeat(60));
    expect(() => checkName("   ")).toThrow();
    expect(() => checkName("x".repeat(61))).toThrow();
    expect(() => checkName("a\0")).toThrow();
  });

  it("secrets_are_64_hex_chars_and_unique", () => {
    const first = newSecret();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(newSecret());
  });

  it("token_hash_is_a_stable_sha256", () => {
    expect(hashToken("abc")).toEqual(hashToken("abc"));
    expect(hashToken("abc")).toHaveLength(32);
    expect(hashToken("abc")).not.toEqual(hashToken("abd"));
    expect(hashToken("abc").toString("hex")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("password_hash_verifies_only_the_same_password", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash).not.toContain("correct horse");
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong horse", hash)).toBe(false);
    expect(await verifyPassword("correct horse", "not-a-hash")).toBe(false);
  });

  it("dummy_hash_costs_the_same_and_matches_nothing", async () => {
    const sameCost = "$argon2id$v=19$m=19456,t=2,p=1$";
    expect(await hashPassword("anything")).toMatch(new RegExp(`^${sameCost.replaceAll("$", "\\$")}`));
    expect(dummyPasswordHash().startsWith(sameCost)).toBe(true);
    expect(await verifyPassword("correct horse", dummyPasswordHash())).toBe(false);
  });

  it("a_password_hashed_with_the_rust_defaults_verifies", async () => {
    expect(await verifyPassword("correct horse", RUST_PHC_FIXTURE)).toBe(true);
    expect(await verifyPassword("wrong horse", RUST_PHC_FIXTURE)).toBe(false);
  });

  it("https_comes_from_the_forwarded_proto", () => {
    expect(isHttps(headers({ "x-forwarded-proto": "https" }))).toBe(true);
    expect(isHttps(headers({ "x-forwarded-proto": "HTTPS" }))).toBe(true);
    expect(isHttps(headers({ "x-forwarded-proto": "http" }))).toBe(false);
    expect(isHttps({})).toBe(false);
  });

  it("the_session_cookie_depends_on_the_scheme", () => {
    const secure = sessionCookie("abc", true);
    expect(secure.startsWith("__Host-soldi_session=abc;")).toBe(true);
    expect(secure).toContain("; Secure");
    expect(secure).toContain("HttpOnly");
    expect(secure).toContain("SameSite=Lax");
    expect(secure).toContain("Path=/");
    expect(secure).toContain("Max-Age=2592000");
    const plain = sessionCookie("abc", false);
    expect(plain.startsWith("soldi_session=abc;")).toBe(true);
    expect(plain).not.toContain("Secure");
    expect(expiredSessionCookie(true).startsWith("__Host-soldi_session=;")).toBe(true);
    expect(expiredSessionCookie(false)).toContain("Max-Age=0");
  });

  it("the_device_cookie_lasts_180_days_and_reads_like_the_session", () => {
    expect(deviceCookie("abc", true)).toBe(
      "__Host-soldi_device=abc; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=15552000",
    );
    expect(deviceCookie("abc", false).startsWith("soldi_device=abc; HttpOnly; SameSite")).toBe(true);
    const both = headers({ cookie: "__Host-soldi_session=s; soldi_device=plain; __Host-soldi_device=host" });
    expect(deviceToken(both)).toBe("host");
    expect(deviceToken(headers({ cookie: "soldi_device=plain" }))).toBe("plain");
    const plainOverHttps = headers({ cookie: "soldi_device=plain", "x-forwarded-proto": "https" });
    expect(deviceToken(plainOverHttps)).toBeUndefined();
    expect(deviceToken(headers({ cookie: "__Host-soldi_session=s" }))).toBeUndefined();
  });

  it("the_host_cookie_wins_and_the_plain_one_counts_only_over_http", () => {
    const both = headers({ cookie: "theme=dark; soldi_session=plain; __Host-soldi_session=host" });
    expect(sessionToken(both)).toBe("host");
    expect(sessionToken(headers({ cookie: "soldi_session=plain" }))).toBe("plain");
    const plainOverHttps = headers({ cookie: "soldi_session=plain", "x-forwarded-proto": "https" });
    expect(sessionToken(plainOverHttps)).toBeUndefined();
    // Node joins repeated Cookie headers with "; " before Fastify sees them.
    expect(sessionToken(headers({ cookie: "a=1; __Host-soldi_session=x" }))).toBe("x");
    expect(sessionToken({})).toBeUndefined();
  });

  it("cross_site_writes_are_detected", () => {
    const crossSite = headers({ "sec-fetch-site": "cross-site" });
    const sameSite = headers({ "sec-fetch-site": "same-site" });
    const otherOrigin = headers({ origin: "https://evil.example", host: "soldi.app" });
    const nullOrigin = headers({ origin: "null", host: "soldi.app" });
    const originWithoutHost = headers({ origin: "https://soldi.app" });

    expect(isCrossSiteWrite("POST", crossSite, undefined)).toBe(true);
    expect(isCrossSiteWrite("POST", sameSite, undefined)).toBe(true);
    expect(isCrossSiteWrite("DELETE", otherOrigin, undefined)).toBe(true);
    expect(isCrossSiteWrite("POST", nullOrigin, undefined)).toBe(true);
    expect(isCrossSiteWrite("POST", originWithoutHost, undefined)).toBe(true);
    expect(isCrossSiteWrite("POST", originWithoutHost, "evil.example")).toBe(true);
    expect(isCrossSiteWrite("POST", originWithoutHost, "soldi.app")).toBe(false);
  });

  it("same_origin_reads_and_non_browser_writes_pass", () => {
    const crossSite = headers({ "sec-fetch-site": "cross-site" });
    const sameOrigin = headers({ "sec-fetch-site": "same-origin" });
    const typedUrl = headers({ "sec-fetch-site": "none" });
    const matchingOrigin = headers({ origin: "https://soldi.app", host: "soldi.app" });

    expect(isCrossSiteWrite("GET", crossSite, undefined)).toBe(false);
    expect(isCrossSiteWrite("POST", sameOrigin, undefined)).toBe(false);
    expect(isCrossSiteWrite("POST", typedUrl, undefined)).toBe(false);
    expect(isCrossSiteWrite("POST", matchingOrigin, undefined)).toBe(false);
    expect(isCrossSiteWrite("POST", {}, undefined)).toBe(false);
  });

  it("trim_drops_rust_white_space_at_both_ends_only", () => {
    expect(trim("\u0085\u3000 a b\t\n")).toBe("a b");
    expect(trim("\ufeffa\u200b")).toBe("\ufeffa\u200b");
    expect(trim("   ")).toBe("");
  });

  it("sol217_trim_stays_linear_on_a_long_inner_whitespace_run", () => {
    const crafted = `x${" ".repeat(100_000)}x`;
    const started = performance.now();
    expect(trim(crafted)).toBe(crafted);
    expect(sessionToken(headers({ cookie: `a=${crafted}; ${SESSION_COOKIE}=token` }))).toBe("token");
    expect(performance.now() - started).toBeLessThan(500);
  });
});
