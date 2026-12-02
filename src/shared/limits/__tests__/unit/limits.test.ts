import type { IncomingHttpHeaders } from "node:http";
import { describe, expect, it } from "vitest";

import { AppError } from "../../../http/problem.ts";
import {
  type Budget,
  clientIp,
  createLimiter,
  EVICT_BATCH,
  emailVerifyKeys,
  type Limiter,
  type LimitKey,
  MAX_KEYS,
  SIGN_IN_EMAIL,
  signUpKeys,
  writeKeys,
} from "../../limits.ts";

const budget: Budget = { name: "test", limit: 3, windowMs: 900_000 };
const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;

const fill = (limiter: Limiter, from: number, to: number, now: number): void => {
  for (let index = from; index < to; index += 1) {
    if (limiter.hit(String(index), budget, now) !== undefined) throw new Error(`refused ${index}`);
  }
};

const refusedFor = (keys: LimitKey[], limiter: Limiter, now: number): number => {
  try {
    limiter.check(keys, now);
  } catch (error) {
    if (error instanceof AppError && error.retryAfter !== undefined) return error.retryAfter;
    throw error;
  }
  throw new Error("expected a refusal");
};

const passes = (keys: LimitKey[], limiter: Limiter, now: number): boolean => {
  try {
    limiter.check(keys, now);
    return true;
  } catch {
    return false;
  }
};

const forwarded = (...lines: string[]): IncomingHttpHeaders => ({ "x-forwarded-for": lines });

describe("limits", () => {
  it("a_loopback_client_has_no_ip_key", () => {
    expect(clientIp({}, "127.0.0.1")).toBeUndefined();
    expect(clientIp({}, "::1")).toBeUndefined();
  });

  it("a_key_spends_its_budget_then_waits_for_the_window_end", () => {
    const limiter = createLimiter();
    const start = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) expect(limiter.hit("ana", budget, start)).toBeUndefined();

    expect(limiter.hit("ana", budget, start)).toBe(900);
    const later = start + 600_500;
    expect(limiter.hit("ana", budget, later)).toBe(300);
    expect(limiter.hit("bia", budget, later)).toBeUndefined();
    expect(limiter.hit("ana", budget, start + 900 * second)).toBeUndefined();
  });

  it("expired_windows_are_swept_every_ten_minutes", () => {
    const short: Budget = { name: "short", limit: 3, windowMs: minute };
    const limiter = createLimiter();
    const start = 0;
    limiter.hit("ana", short, start);

    limiter.hit("bia", short, start + 500 * second);
    expect(limiter.windows.has("ana")).toBe(true);

    limiter.hit("caio", short, start + 600 * second);
    expect([...limiter.windows.keys()].sort()).toEqual(["caio"]);
  });

  it("retry_after_is_never_zero", () => {
    const instant: Budget = { name: "instant", limit: 0, windowMs: 0 };
    expect(createLimiter().hit("ana", instant, 0)).toBe(1);
  });

  it("a_full_map_evicts_its_oldest_windows_to_admit_a_fresh_key", () => {
    const limiter = createLimiter();
    const start = 0;
    limiter.hit("old", budget, start);
    fill(limiter, 1, MAX_KEYS, start + second);

    expect(limiter.hit("new", budget, start + 2 * second)).toBeUndefined();
    expect(limiter.windows.has("old")).toBe(false);
    expect(limiter.windows.has("new")).toBe(true);
    expect(limiter.windows.size).toBe(MAX_KEYS - EVICT_BATCH + 1);
  });

  it("a_flooder_stays_limited_while_fresh_keys_are_admitted", () => {
    const limiter = createLimiter();
    const start = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) limiter.hit("flooder", budget, start);
    fill(limiter, 1, MAX_KEYS, start + second);

    const now = start + 2 * second;
    expect(limiter.hit("new", budget, now)).toBeUndefined();
    expect(limiter.hit("flooder", budget, now)).toBe(898);
  });

  it("eviction_frees_a_batch_so_the_next_fresh_keys_skip_it", () => {
    const limiter = createLimiter();
    const start = 0;
    fill(limiter, 0, MAX_KEYS, start);

    limiter.hit("fresh-0", budget, start);
    expect(limiter.windows.size).toBe(MAX_KEYS - EVICT_BATCH + 1);
    for (let index = 1; index < EVICT_BATCH; index += 1) limiter.hit(`fresh-${index}`, budget, start);
    expect(limiter.windows.size).toBe(MAX_KEYS);
    limiter.hit("one-more", budget, start);
    expect(limiter.windows.size).toBe(MAX_KEYS - EVICT_BATCH + 1);
  });

  it("a_sweep_that_frees_one_window_still_leaves_a_free_batch", () => {
    const limiter = createLimiter();
    const start = 0;
    for (let index = 0; index < MAX_KEYS; index += 1) limiter.hit(String(index), budget, start + index);

    for (let step = 0; step < 3; step += 1) {
      expect(limiter.hit(`fresh-${step}`, budget, start + 900_000 + step)).toBeUndefined();
      expect(limiter.windows.size, String(step)).toBe(MAX_KEYS - EVICT_BATCH + step + 1);
    }
  });

  it("a_full_map_sweeps_expired_keys_to_make_room", () => {
    const limiter = createLimiter();
    const start = 0;
    fill(limiter, 0, MAX_KEYS, start);

    expect(limiter.hit("new", budget, start + 900 * second)).toBeUndefined();
    expect(limiter.windows.size).toBe(1);
  });

  it("a_refused_key_stops_the_check_before_later_keys", () => {
    const limiter = createLimiter();
    const ip = "203.0.113.1";
    for (let attempt = 0; attempt < 3; attempt += 1) limiter.check([[budget, ip]]);

    const refused = (): void => {
      limiter.check([
        [budget, ip],
        [SIGN_IN_EMAIL, "ana"],
      ]);
    };
    expect(refused).toThrow(
      expect.objectContaining({ retryAfter: 900, problem: expect.objectContaining({ status: 429 }) }),
    );
    expect(limiter.windows.size).toBe(1);
  });

  it("one_ip_gets_twenty_sign_ups_a_day_across_hourly_windows", () => {
    const limiter = createLimiter();
    const ip = "192.0.2.1";
    const start = 0;
    for (let hourIndex = 0; hourIndex < 2; hourIndex += 1) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        expect(passes(signUpKeys(ip), limiter, start + hour * hourIndex), `${hourIndex}:${attempt}`).toBe(true);
      }
    }

    const thirdHour = start + hour * 2;
    expect(refusedFor(signUpKeys(ip), limiter, thirdHour)).toBe(22 * 3600);
    expect(passes(signUpKeys("192.0.2.2"), limiter, thirdHour)).toBe(true);
    expect(passes(signUpKeys(ip), limiter, start + hour * 24)).toBe(true);
  });

  it("one_ip_gets_twenty_verification_mails_a_day_across_accounts", () => {
    const limiter = createLimiter();
    const ip = "203.0.113.1";
    const start = 0;
    for (let hourIndex = 0; hourIndex < 2; hourIndex += 1) {
      for (let account = 0; account < 10; account += 1) {
        const user = `user-${hourIndex}-${account}`;
        expect(passes(emailVerifyKeys(ip, user), limiter, start + hour * hourIndex), `${hourIndex}:${account}`).toBe(
          true,
        );
      }
    }

    const thirdHour = start + hour * 2;
    expect(refusedFor(emailVerifyKeys(ip, "fresh-account"), limiter, thirdHour)).toBe(22 * 3600);
    expect(passes(emailVerifyKeys("203.0.113.2", "fresh-account"), limiter, thirdHour)).toBe(true);
  });

  it("one_account_gets_120_writes_a_minute_and_2000_an_hour", () => {
    const limiter = createLimiter();
    const start = 0;
    for (let write = 0; write < 120; write += 1) {
      expect(passes(writeKeys("ana"), limiter, start), String(write)).toBe(true);
    }
    expect(refusedFor(writeKeys("ana"), limiter, start)).toBe(60);
    expect(passes(writeKeys("bia"), limiter, start)).toBe(true);

    for (let step = 1; step < 16; step += 1) {
      for (let write = 0; write < 120; write += 1) {
        expect(passes(writeKeys("ana"), limiter, start + minute * step), `${step}:${write}`).toBe(true);
      }
    }
    const late = start + minute * 16;
    const spent = Array.from({ length: 80 }).filter(() => passes(writeKeys("ana"), limiter, late));
    expect(spent).toHaveLength(80);
    expect(refusedFor(writeKeys("ana"), limiter, late)).toBe(44 * 60);
  });

  it("the_client_is_the_last_forwarded_address_else_the_peer", () => {
    const peer = "10.0.0.9";

    expect(clientIp(forwarded("1.2.3.4, 203.0.113.7 "), peer)).toBe("203.0.113.7");
    expect(clientIp(forwarded("203.0.113.9", "1.2.3.4, 203.0.113.8"), undefined)).toBe("203.0.113.8");
    expect(clientIp(forwarded("not-an-ip"), peer)).toBe(peer);
    expect(clientIp(forwarded("1.2.3.4, 203.0.113.7\u00a0"), peer)).toBe(peer);
    expect(clientIp({}, peer)).toBe(peer);
    expect(clientIp(forwarded("not-an-ip"), undefined)).toBeUndefined();
  });

  it("ipv4_mapped_addresses_are_plain_ipv4", () => {
    const mapped = clientIp(forwarded("::ffff:1.2.3.4"), undefined);
    expect(mapped).toBe(clientIp(forwarded("1.2.3.4"), undefined));
    expect(clientIp({}, "::ffff:1.2.3.4")).toBe(mapped);
  });

  it("ipv6_clients_are_keyed_by_their_slash_56", () => {
    const key = (value: string): string | undefined => clientIp(forwarded(value), undefined);
    expect(key("2001:db8:1:2::1")).toBe(key("2001:db8:1:ff:ffff:ffff:ffff:ffff"));
    expect(key("2001:db8:1:2ff::1")).toBe("2001:db8:1:200::");
    expect(key("2001:db8:1:2::1")).not.toBe(key("2001:db8:1:100::1"));
    expect(key("2001:db8:1:2::1")).not.toBe(key("2001:db8:2::1"));
  });
});
