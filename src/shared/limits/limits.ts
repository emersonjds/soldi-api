import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";

import { AppError } from "../http/problem.ts";

export type Budget = { name: string; limit: number; windowMs: number };
export type LimitKey = [Budget, string | undefined];

const ONE_MINUTE = 60 * 1000;
const FIFTEEN_MINUTES = 15 * ONE_MINUTE;
const ONE_HOUR = 60 * ONE_MINUTE;
const ONE_DAY = 24 * ONE_HOUR;
const SWEEP_EVERY = 10 * ONE_MINUTE;
export const MAX_KEYS = 100_000;
export const EVICT_BATCH = MAX_KEYS / 10;

export const SIGN_IN_IP: Budget = { name: "sign-in-ip", limit: 20, windowMs: FIFTEEN_MINUTES };
export const SIGN_IN_EMAIL_IP: Budget = { name: "sign-in-email-ip", limit: 10, windowMs: FIFTEEN_MINUTES };
export const SIGN_IN_EMAIL: Budget = {
  name: "sign-in-email",
  limit: 10 * SIGN_IN_EMAIL_IP.limit,
  windowMs: FIFTEEN_MINUTES,
};
export const SIGN_UP_IP: Budget = { name: "sign-up-ip", limit: 10, windowMs: ONE_HOUR };
export const SIGN_UP_IP_DAY: Budget = { name: "sign-up-ip-day", limit: 20, windowMs: ONE_DAY };
export const PASSWORD_CHANGE_USER: Budget = { name: "password-change-user", limit: 10, windowMs: FIFTEEN_MINUTES };
export const PASSWORD_RESET_IP: Budget = { name: "password-reset-ip", limit: 10, windowMs: ONE_HOUR };
export const PASSWORD_RESET_EMAIL_IP: Budget = { name: "password-reset-email-ip", limit: 3, windowMs: ONE_HOUR };
export const PASSWORD_RESET_EMAIL: Budget = { name: "password-reset-email", limit: 10, windowMs: ONE_HOUR };
export const PASSWORD_RESET_CONFIRM_IP: Budget = { name: "password-reset-confirm-ip", limit: 20, windowMs: ONE_HOUR };
export const EMAIL_VERIFY_USER: Budget = { name: "email-verify-user", limit: 3, windowMs: ONE_HOUR };
export const EMAIL_VERIFY_IP: Budget = { name: "email-verify-ip", limit: 10, windowMs: ONE_HOUR };
export const EMAIL_VERIFY_IP_DAY: Budget = { name: "email-verify-ip-day", limit: 20, windowMs: ONE_DAY };
export const EMAIL_VERIFY_EMAIL: Budget = { name: "email-verify-email", limit: 3, windowMs: ONE_HOUR };
export const EMAIL_VERIFY_CONFIRM_IP: Budget = { name: "email-verify-confirm-ip", limit: 20, windowMs: ONE_HOUR };

export const WRITES_USER: Budget = { name: "writes-user", limit: 120, windowMs: ONE_MINUTE };
export const WRITES_USER_HOUR: Budget = { name: "writes-user-hour", limit: 2_000, windowMs: ONE_HOUR };

export const READS_USER: Budget = { name: "reads-user", limit: 600, windowMs: ONE_MINUTE };

/** Every signed-in read spends these, whatever the route. */
export const readKeys = (userId: string): LimitKey[] => [[READS_USER, userId]];

/** Every signed-in write spends these, whatever the route. */
export const writeKeys = (userId: string): LimitKey[] => [
  [WRITES_USER, userId],
  [WRITES_USER_HOUR, userId],
];

/** A new account and a taken e-mail spend the same keys. */
export const signUpKeys = (ip: string | undefined): LimitKey[] => [
  [SIGN_UP_IP, ip],
  [SIGN_UP_IP_DAY, ip],
];

export const emailVerifyKeys = (ip: string | undefined, userId: string): LimitKey[] => [
  [EMAIL_VERIFY_IP, ip],
  [EMAIL_VERIFY_IP_DAY, ip],
  [EMAIL_VERIFY_USER, userId],
];

/** False when the address has had its mails for the hour: the mail is skipped and the answer stays the same. */
export const spendsVerificationMail = (limiter: Limiter, email: string): boolean =>
  limiter.hit(`${EMAIL_VERIFY_EMAIL.name}:${email.toLowerCase()}`, EMAIL_VERIFY_EMAIL, performance.now()) === undefined;

type Window = { ends: number; count: number };

const byCountThenEnd = ([leftKey, left]: [string, Window], [rightKey, right]: [string, Window]): number =>
  left.count - right.count || left.ends - right.ends || (leftKey < rightKey ? -1 : 1);

// In-process map: right for one Railway instance only.
export const createLimiter = () => {
  const windows = new Map<string, Window>();
  let lastSweep: number | undefined;

  /** Spends one unit of `key`; a refusal returns the seconds until its window ends. `now` is monotonic ms. */
  const hit = (key: string, budget: Budget, now: number): number | undefined => {
    lastSweep ??= now;
    const full = windows.size >= MAX_KEYS && !windows.has(key);
    if (full || now - lastSweep >= SWEEP_EVERY) {
      for (const [storedKey, window] of windows) if (window.ends <= now) windows.delete(storedKey);
      lastSweep = now;
      // The lowest counts (nearest their end among equals) go until EVICT_BATCH slots are free,
      // so throwaway keys go before refusing counters.
      const excess = windows.size - (MAX_KEYS - EVICT_BATCH);
      if (excess > 0) {
        for (const [evictedKey] of [...windows].sort(byCountThenEnd).slice(0, excess)) windows.delete(evictedKey);
      }
    }
    let window = windows.get(key);
    if (window === undefined || window.ends <= now) {
      window = { ends: now + budget.windowMs, count: 0 };
      windows.set(key, window);
    }
    window.count += 1;
    if (window.count <= budget.limit) return undefined;
    return Math.max(1, Math.ceil(Math.floor(window.ends - now) / 1000));
  };

  /** Spends one unit of each known key in order; the first key over its budget refuses and later keys are left untouched. */
  const check = (keys: LimitKey[], now = performance.now()): void => {
    for (const [budget, value] of keys) {
      if (value === undefined) continue;
      const retryAfter = hit(`${budget.name}:${value}`, budget, now);
      if (retryAfter !== undefined) throw AppError.tooManyRequests(retryAfter);
    }
  };

  const readonlyWindows: ReadonlyMap<string, Window> = windows;
  return { hit, check, windows: readonlyWindows };
};

export type Limiter = ReturnType<typeof createLimiter>;

const parseIp = (text: string): string | undefined => {
  const version = isIP(text);
  if (version === 4) return text;
  if (version !== 6 || text.includes("%")) return undefined;
  const [head = "", tail] = new URL(`http://[${text}]`).hostname.slice(1, -1).split("::");
  const toGroups = (part: string): number[] => (part === "" ? [] : part.split(":").map((group) => parseInt(group, 16)));
  const headGroups = toGroups(head);
  const tailGroups = tail === undefined ? [] : toGroups(tail);
  const groups = [...headGroups, ...Array<number>(8 - headGroups.length - tailGroups.length).fill(0), ...tailGroups];
  const [, , , , , mappedMarker = 0, high = 0, low = 0] = groups;
  if (groups.slice(0, 5).every((group) => group === 0) && mappedMarker === 0xffff) {
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  return groups.map((group) => group.toString(16)).join(":");
};

const isLoopback = (ip: string): boolean => ip.startsWith("127.") || ip === "0:0:0:0:0:0:0:1";

const slash56 = (ip: string): string => {
  const masked = ip.split(":").map((group, index) => {
    if (index < 3) return group;
    if (index === 3) return (parseInt(group, 16) & 0xff00).toString(16);
    return "0";
  });
  return new URL(`http://[${masked.join(":")}]`).hostname.slice(1, -1);
};

// The last `X-Forwarded-For` address (Railway's edge appends the one it saw; earlier ones can be forged), else the
// socket peer; IPv4-mapped becomes IPv4, IPv6 is cut to its /56; a loopback client (local, e2e) gets no IP key.
export const clientIp = (headers: IncomingHttpHeaders, peer: string | undefined): string | undefined => {
  const header = headers["x-forwarded-for"];
  const lastLine = Array.isArray(header) ? header.at(-1) : header;
  // A value with a byte outside tab and 0x20..=0x7E falls back to the peer, as the contract does.
  const visibleLine = lastLine !== undefined && /^[\t\x20-\x7e]*$/.test(lastLine) ? lastLine : undefined;
  const lastAddress = visibleLine?.split(",").at(-1)?.trim();
  const ip =
    (lastAddress === undefined ? undefined : parseIp(lastAddress)) ?? (peer === undefined ? undefined : parseIp(peer));
  if (ip === undefined || isLoopback(ip)) return undefined;
  return ip.includes(":") ? slash56(ip) : ip;
};
