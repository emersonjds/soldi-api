import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type Session, useApp } from "../../../../../test/harness.ts";
import { insertAutoPayments } from "../../../../shared/db/entries.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import { insertEntry, linkBill } from "../../../transactions/repository.ts";
import { anyBehind, behind, billCategoryIds, insertAll, insertBill, listBills, paidThrough } from "../../repository.ts";
import type { CreateBill } from "../../schemas.ts";

const { db, anotherUser } = useApp();

const thisMonth = (): string => `${todaySaoPaulo().slice(0, 7)}-01`;

const userWithCategories = async (email: string): Promise<[Session, string]> => {
  const user = await anotherUser(email);
  return [user, String((await user.get("/api/auth/me")).body.id)];
};

const category = async (userId: string, name: string): Promise<string> => {
  const { rows } = await db().execute<{ id: string }>(
    sql`SELECT id FROM categories WHERE user_id = ${userId} AND name = ${name}`,
  );
  return String(rows[0]?.id);
};

const bill = (
  name: string,
  amount: string,
  dueDay: number,
  categoryId: string,
): CreateBill & { amount: string; category_id: string } => ({
  name,
  amount,
  due_day: dueDay,
  category_id: categoryId,
  closing_day: null,
  installments: null,
  last_month: null,
  variable: false,
});

const rentOf = async (email: string): Promise<[string, string]> => {
  const [, userId] = await userWithCategories(email);
  await insertAll(db(), userId, [bill("Aluguel", "1500", 10, await category(userId, "Aluguel"))]);
  const { rows } = await db().execute<{ id: string }>(sql`
    UPDATE recurring_bills SET auto_paid_through = '2026-09-20' WHERE user_id = ${userId} RETURNING id`);
  return [userId, String(rows[0]?.id)];
};

const payments = async (billId: string): Promise<[string, string][]> => {
  const { rows } = await db().execute<{ date: string; amount: string }>(sql`
    SELECT date::text AS date, amount::text AS amount FROM transactions
    WHERE recurring_bill_id = ${billId} ORDER BY date`);
  return rows.map((row) => [row.date, row.amount]);
};

describe("bills repository", () => {
  it("bills_are_listed_by_due_day_then_name_and_only_the_owners", async () => {
    const [, ana] = await userWithCategories("ana@example.com");
    const [, bia] = await userWithCategories("bia@example.com");
    const rent = await category(ana, "Aluguel");
    const light = await category(ana, "Luz");
    await insertAll(db(), ana, [
      bill("Luz", "120.5", 10, light),
      bill("Aluguel", "1500", 5, rent),
      bill("Água", "80", 10, light),
    ]);
    await insertAll(db(), bia, [bill("Luz", "99", 1, await category(bia, "Luz"))]);

    const listed = await listBills(db(), ana, false, thisMonth());

    expect(listed.map((listedBill) => listedBill.name)).toEqual(["Aluguel", "Água", "Luz"]);
    expect(listed[2]).toMatchObject({ amount: "120.50", due_day: 10, category_id: light, active: true });
    expect(await listBills(db(), bia, false, thisMonth())).toHaveLength(1);
  });

  it("sol233_an_accented_name_sorts_with_its_letter_on_the_same_due_day", async () => {
    const [, ana] = await userWithCategories("ana@example.com");
    const light = await category(ana, "Luz");
    await insertAll(db(), ana, [bill("Zebra", "1", 10, light), bill("Água", "1", 10, light)]);

    const listed = await listBills(db(), ana, false, thisMonth());

    expect(listed.map((listedBill) => listedBill.name)).toEqual(["Água", "Zebra"]);
  });

  it("archived_and_inactive_bills_leave_the_list", async () => {
    const [, ana] = await userWithCategories("ana@example.com");
    const light = await category(ana, "Luz");
    await insertAll(db(), ana, [
      bill("Luz", "1", 1, light),
      bill("Velha", "1", 1, light),
      bill("Pausada", "1", 1, light),
    ]);
    await db().execute(sql`UPDATE recurring_bills SET archived_at = now() WHERE name = 'Velha'`);
    await db().execute(sql`UPDATE recurring_bills SET last_month = '2026-01-01' WHERE name = 'Pausada'`);

    const listed = await listBills(db(), ana, false, thisMonth());

    expect(listed.map((listedBill) => listedBill.name)).toEqual(["Luz"]);
  });

  it("only_own_active_bill_categories_qualify", async () => {
    const [anaSession, ana] = await userWithCategories("ana@example.com");
    const [, bia] = await userWithCategories("bia@example.com");
    const light = await category(ana, "Luz");
    const rent = await category(ana, "Aluguel");
    const market = await category(ana, "Mercado");
    const theirs = await category(bia, "Luz");
    expect((await anaSession.delete(`/api/categories/${rent}`)).status).toBe(204);

    expect(await billCategoryIds(db(), ana, [light, rent, market, theirs])).toEqual([light]);
  });

  it("d55_only_the_users_bills_behind_today_are_found_and_moved", async () => {
    const [ana, rent] = await rentOf("ana@example.com");
    const [bia, theirs] = await rentOf("bia@example.com");

    expect(await anyBehind(db(), ana, "2026-11-25")).toBe(true);
    expect(await anyBehind(db(), ana, "2026-09-20")).toBe(false);
    expect(await behind(db(), ana, "2026-11-25")).toEqual([[rent, "2026-09-20"]]);

    await paidThrough(db(), ana, await behind(db(), ana, "2026-11-25"), "2026-11-25");

    expect(await anyBehind(db(), ana, "2026-11-25")).toBe(false);
    expect(await behind(db(), ana, "2026-11-25")).toEqual([]);
    expect(await behind(db(), bia, "2026-11-25")).toEqual([[theirs, "2026-09-20"]]);
  });

  it("d55_a_bill_created_or_resumed_after_the_read_keeps_its_watermark", async () => {
    const [ana, rent] = await rentOf("ana@example.com");
    const light = await category(ana, "Luz");
    await insertAll(db(), ana, [bill("Luz", "200", 24, light)]);
    await db().execute(sql`UPDATE recurring_bills SET auto_paid_through = '2026-11-25' WHERE id <> ${rent}`);
    const read = await behind(db(), ana, "2026-11-25");
    await insertAll(db(), ana, [bill("Água", "90", 24, light)]);
    await db().execute(sql`UPDATE recurring_bills SET auto_paid_through = '2026-11-24' WHERE id <> ${rent}`);

    await paidThrough(db(), ana, read, "2026-11-25");

    const left = await behind(db(), ana, "2026-11-25");
    expect(left).toHaveLength(2);
    expect(left.every(([id, through]) => id !== rent && through === "2026-11-24")).toBe(true);
  });

  it("d55_auto_payments_insert_only_own_open_bill_months", async () => {
    const [ana, rent] = await rentOf("ana@example.com");
    const [, theirs] = await rentOf("bia@example.com");
    const rentCategory = await category(ana, "Aluguel");
    await db().execute(sql`
      INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id)
      VALUES (${ana}, '2026-10-05', 1400, 'bill', ${rentCategory}, ${rent})`);

    const written = await insertAutoPayments(
      db(),
      ana,
      [rent, rent, theirs],
      ["2026-10-10", "2026-11-10", "2026-11-10"],
      [null, null, null],
    );

    expect(written).toBe(1);
    expect(await payments(rent)).toEqual([
      ["2026-10-05", "1400.00"],
      ["2026-11-10", "1500.00"],
    ]);
    expect(await payments(theirs)).toEqual([]);
  });

  it("sol295_an_auto_payment_books_its_given_amount_before_the_months_and_the_bills", async () => {
    const [ana, rent] = await rentOf("ana@example.com");
    await db().execute(sql`
      INSERT INTO bill_months (user_id, bill_id, month, amount) VALUES
        (${ana}, ${rent}, '2026-10-01', 1600), (${ana}, ${rent}, '2026-11-01', 1600)`);

    await insertAutoPayments(
      db(),
      ana,
      [rent, rent, rent],
      ["2026-10-10", "2026-11-10", "2026-12-10"],
      ["70.05", null, null],
    );

    expect(await payments(rent)).toEqual([
      ["2026-10-10", "70.05"],
      ["2026-11-10", "1600.00"],
      ["2026-12-10", "1500.00"],
    ]);
  });

  it("d55_a_bill_on_a_category_no_longer_bill_is_not_auto_paid", async () => {
    const [ana, rent] = await rentOf("ana@example.com");
    await db().execute(sql`UPDATE categories SET kind = 'daily' WHERE user_id = ${ana} AND name = 'Aluguel'`);

    expect(await insertAutoPayments(db(), ana, [rent], ["2026-11-10"], [null])).toBe(0);
    expect(await payments(rent)).toEqual([]);
  });

  it("only_a_standalone_bill_entry_links_to_a_bill", async () => {
    const [, ana] = await userWithCategories("ana@example.com");
    const rent = await category(ana, "Aluguel");
    const created = await insertBill(db(), ana, bill("Aluguel", "10", 7, rent));
    const entry = (kind: "bill" | "daily") => ({ date: "2026-11-07", amount: "10", kind, category_id: rent });
    const member = await insertEntry(db(), ana, entry("bill"), crypto.randomUUID(), "month");
    const daily = await insertEntry(db(), ana, entry("daily"), null, null);
    const standalone = await insertEntry(db(), ana, entry("bill"), null, null);

    for (const refused of [member, daily]) {
      expect(await linkBill(db(), ana, refused, created.id, rent)).toBe(false);
    }
    expect(await linkBill(db(), ana, standalone, created.id, rent)).toBe(true);
  });
});
