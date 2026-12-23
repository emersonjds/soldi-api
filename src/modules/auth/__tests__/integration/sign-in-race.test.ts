import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { PASSWORD } from "../../../../../test/harness.ts";
import { useTransactions } from "../../../transactions/__tests__/integration/helpers.ts";

const { db, anotherUser, signIn, holding, behind } = useTransactions();

describe("sign-in race", () => {
  it("a_password_replaced_while_a_sign_in_runs_leaves_that_sign_in_without_a_session", async () => {
    await anotherUser("ana@example.com");
    await db().execute(sql`DELETE FROM sessions`);
    const change = await holding("UPDATE users SET password_hash = 'replaced' WHERE email = $1", ["ana@example.com"]);

    const [status, refused] = await behind(change, 1, signIn("ana@example.com", PASSWORD));

    expect(status).toBe(401);
    expect(refused.cookie).toBeUndefined();
    const { rows } = await db().execute(sql`SELECT 1 FROM sessions`);
    expect(rows).toEqual([]);
  });
});
