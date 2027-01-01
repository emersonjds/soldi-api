import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { sessionOf, useApp } from "../../../../../test/harness.ts";

const { db, anotherUser, buildOwned } = useApp();

const SWITCHES = "/api/admin/features";
const CARDS = `${SWITCHES}/cards`;

const ownedApp = async () => {
  const ana = await anotherUser("ana@example.com");
  const bia = await anotherUser("bia@example.com");
  const app = await buildOwned(String((await ana.get("/api/auth/me")).body.id));
  return { app, owner: sessionOf(app, ana.cookie), other: sessionOf(app, bia.cookie) };
};

const storedChanges = async (): Promise<number> => {
  const { rows } = await db().execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM feature_changes`);
  return rows[0]?.count ?? 0;
};

describe("feature switches", () => {
  it("signed_out_is_401_on_both_routes", async () => {
    const signedOut = sessionOf((await ownedApp()).app, undefined);

    expect((await signedOut.get(SWITCHES)).status).toBe(401);
    expect((await signedOut.put(CARDS, { state: "everyone" })).status).toBe(401);
  });

  it("another_account_gets_the_404_of_an_unknown_path_whatever_it_sends", async () => {
    const { app, other } = await ownedApp();
    const unknownPath = await other.get("/api/nothing-here");
    expect(unknownPath.status).toBe(404);

    expect(await other.get(SWITCHES)).toEqual(unknownPath);
    expect(await other.put(CARDS, { state: "everyone" })).toEqual(unknownPath);
    expect(await other.put(CARDS, { state: "sometimes", extra: true })).toEqual(unknownPath);
    expect(await other.put(`${SWITCHES}/unknown`, { state: "off" })).toEqual(unknownPath);
    const malformed = await app.inject({
      method: "PUT",
      url: CARDS,
      headers: { cookie: other.cookie, "content-type": "application/json" },
      payload: "{",
    });
    expect(malformed.statusCode).toBe(404);
    expect(await storedChanges()).toBe(0);
  });

  it("without_an_owner_everyone_gets_404", async () => {
    const ana = await anotherUser("ana@example.com");

    expect((await ana.get(SWITCHES)).status).toBe(404);
    expect((await ana.put(CARDS, { state: "only-me" })).status).toBe(404);
  });

  it("a_feature_never_switched_is_off_without_a_time", async () => {
    const { owner } = await ownedApp();

    expect(await owner.list(SWITCHES)).toEqual([{ feature: "cards", state: "off", changed_at: null }]);
    expect(await owner.put(CARDS, { state: "off" })).toEqual({
      status: 200,
      body: { feature: "cards", state: "off", changed_at: null },
    });
    expect(await storedChanges()).toBe(0);
  });

  it("each_state_saves_and_reads_back_with_its_time", async () => {
    const { owner } = await ownedApp();
    const times: string[] = [];

    for (const state of ["only-me", "everyone", "off"]) {
      const { status, body } = await owner.put(CARDS, { state });
      expect(status).toBe(200);
      expect(body).toEqual({ feature: "cards", state, changed_at: expect.any(String) });
      expect(Math.abs(Date.now() - Date.parse(String(body.changed_at)))).toBeLessThan(60_000);
      expect(await owner.list(SWITCHES)).toEqual([body]);
      times.push(String(body.changed_at));
    }

    expect(times).toEqual([...times].sort());
    expect(await storedChanges()).toBe(3);
  });

  it("the_same_state_again_writes_nothing_even_at_once", async () => {
    const { owner } = await ownedApp();

    const [first, ...repeated] = await Promise.all(
      Array.from({ length: 4 }, () => owner.put(CARDS, { state: "only-me" })),
    );

    expect(first?.status).toBe(200);
    for (const answer of repeated) expect(answer).toEqual(first);
    expect(await owner.put(CARDS, { state: "only-me" })).toEqual(first);
    expect(await storedChanges()).toBe(1);
  });

  it("an_unknown_key_is_400_and_a_bad_body_422", async () => {
    const { owner } = await ownedApp();

    expect((await owner.put(`${SWITCHES}/unknown`, { state: "off" })).status).toBe(400);
    expect((await owner.put(CARDS, { state: "sometimes" })).status).toBe(422);
    expect((await owner.put(CARDS, { state: "off", extra: true })).status).toBe(422);
    expect(await storedChanges()).toBe(0);
  });
});
