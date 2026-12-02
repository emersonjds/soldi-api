import { describe, expect, it } from "vitest";

import { useApp } from "../../../../../test/harness.ts";
import { faturaIsPaid } from "../../cards.ts";

const { db, anotherUser } = useApp();

describe("cards", () => {
  it("an_unknown_card_has_no_paid_fatura", async () => {
    const ana = await anotherUser("ana@example.com");
    const userId = String((await ana.get("/api/auth/me")).body.id);

    expect(await faturaIsPaid(db(), userId, "00000000-0000-0000-0000-000000000000", ["2026-09-10"])).toBe(false);
  });
});
