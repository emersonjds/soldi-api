import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PASSWORD, type Session, useApp } from "../../../../../test/harness.ts";
import { createDatabase } from "../../../db/client.ts";
import { bindOwner } from "../../features.ts";

const { db, anotherUser } = useApp();

const OWNER_EMAIL = "owner@example.com";

const idOf = async (user: Session): Promise<string> => String((await user.get("/api/auth/me")).body.id);

const verify = (email: string) =>
  db().execute(sql`UPDATE users SET email_verified_at = now() WHERE email = ${email}::text::citext`);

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
