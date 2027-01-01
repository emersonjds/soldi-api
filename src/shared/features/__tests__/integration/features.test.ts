import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PASSWORD, type Session, sessionOf, useApp } from "../../../../../test/harness.ts";
import { signedIn } from "../../../auth/auth.ts";
import { createDatabase } from "../../../db/client.ts";
import { createLimiter } from "../../../limits/limits.ts";
import { accessOf, bindOwner, requiresFeature } from "../../features.ts";

const { db, anotherUser, buildOwned } = useApp();

const OWNER_EMAIL = "owner@example.com";

const idOf = async (user: Session): Promise<string> => String((await user.get("/api/auth/me")).body.id);

const verify = (email: string) =>
  db().execute(sql`UPDATE users SET email_verified_at = now() WHERE email = ${email}::text::citext`);

const switchTo = (state: string, feature = "cards") =>
  db().execute(sql`INSERT INTO feature_changes (feature, state) VALUES (${feature}, ${state})`);

describe("bindOwner", () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

  afterEach(() => {
    logged.mockClear();
  });

  it("binds_nobody_without_an_address", async () => {
    await anotherUser(OWNER_EMAIL);
    await verify(OWNER_EMAIL);

    expect(await bindOwner(db(), undefined)).toBeUndefined();
    expect(await bindOwner(db(), "")).toBeUndefined();
    expect(logged).not.toHaveBeenCalled();
  });

  it("binds_nobody_to_an_unknown_or_unverified_address", async () => {
    await anotherUser(OWNER_EMAIL);

    for (const email of ["unknown@example.com", OWNER_EMAIL]) {
      logged.mockClear();
      expect(await bindOwner(db(), email)).toBeUndefined();
      expect(logged).toHaveBeenCalledOnce();
      expect(JSON.stringify(logged.mock.calls)).toContain("owner not bound");
      expect(JSON.stringify(logged.mock.calls)).not.toContain(email);
    }
  });

  it("binds_a_verified_address_in_any_case_and_keeps_it", async () => {
    const owner = await idOf(await anotherUser(OWNER_EMAIL));
    await verify(OWNER_EMAIL);

    expect(await bindOwner(db(), "OWNER@Example.com")).toBe(owner);
    expect(await bindOwner(db(), OWNER_EMAIL)).toBe(owner);
    expect(logged).not.toHaveBeenCalled();
  });

  it("keeps_the_account_after_its_address_changes", async () => {
    const owner = await idOf(await anotherUser(OWNER_EMAIL));
    await verify(OWNER_EMAIL);
    await bindOwner(db(), OWNER_EMAIL);

    await db().execute(sql`UPDATE users SET email = 'moved@example.com' WHERE id = ${owner}`);
    await anotherUser(OWNER_EMAIL);
    await verify(OWNER_EMAIL);

    expect(await bindOwner(db(), OWNER_EMAIL)).toBe(owner);
  });

  it("never_moves_to_a_new_account_with_the_address_of_a_deleted_one", async () => {
    const first = await anotherUser(OWNER_EMAIL);
    const owner = await idOf(first);
    await verify(OWNER_EMAIL);
    await bindOwner(db(), OWNER_EMAIL);

    expect((await first.delete("/api/me", { password: PASSWORD })).status).toBe(204);
    const successor = await idOf(await anotherUser(OWNER_EMAIL));
    await verify(OWNER_EMAIL);

    expect(successor).not.toBe(owner);
    expect(await bindOwner(db(), OWNER_EMAIL)).toBe(owner);
  });

  it("starts_without_an_owner_when_the_database_fails", async () => {
    const unreachable = createDatabase("postgres://soldi:soldi@127.0.0.1:1/soldi");

    expect(await bindOwner(unreachable.db, OWNER_EMAIL)).toBeUndefined();
    await unreachable.pool.end();

    expect(logged).toHaveBeenCalledOnce();
    expect(JSON.stringify(logged.mock.calls)).toContain("owner lookup failed");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(OWNER_EMAIL);
  });
});

describe("accessOf", () => {
  const OWNER = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";

  it("shows_each_account_what_the_state_opens", async () => {
    const ownerSees: [string | undefined, string[]][] = [
      [undefined, []],
      ["only-me", ["cards"]],
      ["everyone", ["cards"]],
      ["off", []],
    ];
    for (const [state, features] of ownerSees) {
      if (state !== undefined) await switchTo(state);
      const forOthers = state === "everyone" ? ["cards"] : [];

      expect(await accessOf(db(), OWNER, OWNER), state).toEqual({ admin: true, features });
      expect(await accessOf(db(), OWNER, OTHER), state).toEqual({ admin: false, features: forOthers });
      expect(await accessOf(db(), undefined, OWNER), state).toEqual({ admin: false, features: forOthers });
    }
  });

  it("ignores_a_stored_key_the_code_does_not_know", async () => {
    await switchTo("everyone", "retired");

    expect(await accessOf(db(), OWNER, OWNER)).toEqual({ admin: true, features: [] });
  });
});

describe("requiresFeature", () => {
  const PROBE = "/api/probe";

  it("answers_404_from_the_next_request_to_whoever_the_state_leaves_out", async () => {
    const ana = await anotherUser(OWNER_EMAIL);
    const bia = await anotherUser("bia@example.com");
    const ownerId = await idOf(ana);
    const app = await buildOwned(ownerId);
    app.get(
      PROBE,
      { onRequest: [signedIn(db(), createLimiter()), requiresFeature(db(), ownerId, "cards")] },
      async () => ({ open: true }),
    );
    const owner = sessionOf(app, ana.cookie);
    const other = sessionOf(app, bia.cookie);
    const signedOut = sessionOf(app, undefined);
    const unknownPath = await owner.get("/api/nothing-here");
    expect(unknownPath.status).toBe(404);
    const open = { status: 200, body: { open: true } };

    for (const [state, forOwner, forOther] of [
      ["off", unknownPath, unknownPath],
      ["only-me", open, unknownPath],
      ["everyone", open, open],
      ["off", unknownPath, unknownPath],
    ] as const) {
      await switchTo(state);
      expect(await owner.get(PROBE), state).toEqual(forOwner);
      expect(await other.get(PROBE), state).toEqual(forOther);
      expect((await signedOut.get(PROBE)).status, state).toBe(401);
    }
  });
});
