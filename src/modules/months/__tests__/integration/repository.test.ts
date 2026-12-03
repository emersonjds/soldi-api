import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { useApp } from "../../../../../test/harness.ts";
import { monthBills } from "../../repository.ts";

const { db, anotherUser } = useApp();

describe("months repository", () => {
  it("sol233_month_bills_on_the_same_due_day_sort_by_name_the_portuguese_way", async () => {
    const user = await anotherUser("ana@example.com");
    const userId = String((await user.get("/api/auth/me")).body.id);
    await db().execute(sql`
      INSERT INTO recurring_bills (user_id, name, amount, due_day, category_id, active_since)
      SELECT ${userId}::uuid, bill.name, 1, 10, category.id, now()::date
      FROM categories category, UNNEST(ARRAY['Zebra', 'Água']) AS bill(name)
      WHERE category.user_id = ${userId} AND category.name = 'Luz'`);

    const bills = await monthBills(db(), userId);

    expect(bills.map((bill) => bill.name)).toEqual(["Água", "Zebra"]);
  });
});
