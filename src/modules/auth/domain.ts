import { createHash, randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { hash, verify } from "@node-rs/argon2";

import { AppError, rejectNul } from "../../shared/http/problem.ts";

/** D6. Over plain HTTP (local development) browsers may refuse a `Secure` cookie, so the session rides in `soldi_session` there. */
export const SESSION_COOKIE = "__Host-soldi_session";
export const PLAIN_SESSION_COOKIE = "soldi_session";
export const SESSION_DAYS = 30;
/** D39. A browser that signed in before skips the per-e-mail sign-in ceiling. */
export const DEVICE_COOKIE = "__Host-soldi_device";
export const PLAIN_DEVICE_COOKIE = "soldi_device";
export const DEVICE_DAYS = 180;

/** Argon2 default parameters with a password nobody knows; sign-in verifies against it when the e-mail is unknown. */
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$LQzD6bTFuUbWQ35+CFbKXw$7x8VZQkRMrI/ptiG/Um0Ural4C1PMr9El05qYAXieyU";

export const MAX_EMAIL_BYTES = 254;

// Rust's `str::trim` and `char::is_whitespace` use Unicode White_Space; JS `trim` and `\s` differ on U+0085 and U+FEFF.
// SOL-217: a scan, not `^\s+|\s+$`, which is quadratic on a long inner run. Every White_Space code point is one UTF-16 unit.
const WHITE_SPACE = /^\p{White_Space}$/u;
export const trim = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text.charAt(start))) start += 1;
  while (end > start && WHITE_SPACE.test(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
};
const characterCount = (text: string): number => [...text].length;

export const normalizeEmail = (input: string): string => {
  rejectNul("email", input);
  const email = trim(input).toLowerCase();
  const at = email.indexOf("@");
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const labels = domain.split(".");
  const valid =
    at !== -1 &&
    local !== "" &&
    Buffer.byteLength(email) <= MAX_EMAIL_BYTES &&
    !domain.includes("@") &&
    !/\p{White_Space}/u.test(email) &&
    labels.length >= 2 &&
    labels.every((label) => label !== "");
  if (!valid) throw AppError.invalid("email", "must be an email address");
  return email;
};

export const checkPassword = (password: string): void => {
  const length = characterCount(password);
  if (length < 8 || length > 128) throw AppError.invalid("password", "must have 8 to 128 characters");
};

export const checkName = (input: string): string => {
  rejectNul("name", input);
  const name = trim(input);
  if (name === "" || characterCount(name) > 60) throw AppError.invalid("name", "must have 1 to 60 characters");
  return name;
};

export const wrongPassword = (): AppError => AppError.rule("wrong-password", "The current password is wrong.");

/** The given name trimmed, or the part of the (normalized) e-mail before `@` when blank. */
export const displayName = (input: string | null | undefined, email: string): string => {
  const name = input === null || input === undefined ? "" : trim(input);
  if (name === "") {
    const [local = email] = email.split("@");
    return [...local].slice(0, 100).join("");
  }
  rejectNul("name", name);
  if (characterCount(name) > 100) throw AppError.invalid("name", "must have 1 to 100 characters");
  return name;
};

/** 32 random bytes as lowercase hex. */
export const newSecret = (): string => randomBytes(32).toString("hex");

/** 32 random bytes, base64url without padding (43 characters), for the link in the e-mail. */
export const newResetToken = (): string => randomBytes(32).toString("base64url");

export const invalidResetLink = (): AppError =>
  AppError.rule("invalid-reset-link", "This link expired or was already used.");

export const emailAlreadyVerified = (): AppError =>
  AppError.rule("email-already-verified", "Este e-mail já foi verificado.");

export const invalidVerificationLink = (): AppError =>
  AppError.rule("invalid-verification-link", "Este link de verificação é inválido ou expirou.");

export const hashToken = (token: string): Buffer => createHash("sha256").update(token).digest();

/** `@node-rs/argon2` defaults are Rust's `Argon2::default()`: argon2id, m=19456, t=2, p=1. */
export const hashPassword = (password: string): Promise<string> => hash(password);

export const verifyPassword = async (password: string, storedHash: string): Promise<boolean> => {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
};

export const dummyPasswordHash = (): string => DUMMY_PASSWORD_HASH;

const headerText = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** Railway's edge terminates TLS and says so in `X-Forwarded-Proto`. */
export const isHttps = (headers: IncomingHttpHeaders): boolean =>
  headerText(headers, "x-forwarded-proto")?.toLowerCase() === "https";

const cookie = (headers: IncomingHttpHeaders, name: string): string | undefined => {
  for (const pair of (headers.cookie ?? "").split(";")) {
    const trimmed = trim(pair);
    if (trimmed.startsWith(`${name}=`)) return trimmed.slice(name.length + 1);
  }
  return undefined;
};

/** `__Host-soldi_session` first; `soldi_session` only when the request is not HTTPS. */
export const sessionToken = (headers: IncomingHttpHeaders): string | undefined =>
  cookie(headers, SESSION_COOKIE) ?? (isHttps(headers) ? undefined : cookie(headers, PLAIN_SESSION_COOKIE));

/** `__Host-soldi_device` first; `soldi_device` only when the request is not HTTPS. */
export const deviceToken = (headers: IncomingHttpHeaders): string | undefined =>
  cookie(headers, DEVICE_COOKIE) ?? (isHttps(headers) ? undefined : cookie(headers, PLAIN_DEVICE_COOKIE));

const cookieLine = (host: string, plain: string, value: string, https: boolean, maxAge: number): string =>
  `${https ? host : plain}=${value}; HttpOnly${https ? "; Secure" : ""}; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

const ONE_DAY_SECONDS = 24 * 60 * 60;

export const sessionCookie = (token: string, https: boolean): string =>
  cookieLine(SESSION_COOKIE, PLAIN_SESSION_COOKIE, token, https, SESSION_DAYS * ONE_DAY_SECONDS);

export const expiredSessionCookie = (https: boolean): string =>
  cookieLine(SESSION_COOKIE, PLAIN_SESSION_COOKIE, "", https, 0);

export const deviceCookie = (token: string, https: boolean): string =>
  cookieLine(DEVICE_COOKIE, PLAIN_DEVICE_COOKIE, token, https, DEVICE_DAYS * ONE_DAY_SECONDS);

/**
 * A browser write must come from our own origin; requests with neither `Sec-Fetch-Site` nor `Origin` (curl, tests)
 * pass. `authority` is the request URI authority, the host on HTTP/2.
 */
export const isCrossSiteWrite = (
  method: string,
  headers: IncomingHttpHeaders,
  authority: string | undefined,
): boolean => {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  const site = headerText(headers, "sec-fetch-site");
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  const origin = headerText(headers, "origin");
  if (origin === undefined) return false;
  const separator = origin.indexOf("://");
  const host = headerText(headers, "host") ?? authority;
  if (separator === -1 || host === undefined) return true;
  return origin.slice(separator + "://".length) !== host;
};
