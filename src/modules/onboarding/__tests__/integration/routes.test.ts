import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { type Session, sessionOf, useApp } from "../../../../../test/harness.ts";

const { db, send, anotherUser, buildOwned } = useApp();

const ONBOARDING = "/api/onboarding";

const categoryId = async (user: Session, name: string): Promise<string> => {
  const found = (await user.list("/api/categories")).find((category) => category.name === name);
  return String(found?.id);
};

const bill = (name: string, amount: string, dueDay: number, category: string) => ({
  name,
  amount,
  due_day: dueDay,
  category_id: category,
});

describe("onboarding", () => {
  it("onboarding_answers_with_what_the_account_sees", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const app = await buildOwned(String((await ana.get("/api/auth/me")).body.id));
    await db().execute(sql`INSERT INTO feature_changes (feature, state) VALUES ('cards', 'only-me')`);
    const body = { opening_balance: "0", opening_date: "2026-11-01" };

    const owner = await sessionOf(app, ana.cookie).post(ONBOARDING, body);
    const other = await sessionOf(app, bia.cookie).post(ONBOARDING, body);

    expect(owner).toMatchObject({ status: 200, body: { onboarded: true, admin: true, features: ["cards"] } });
    expect(other).toMatchObject({ status: 200, body: { onboarded: true, admin: false, features: [] } });
  });

  it("onboarding_saves_balance_and_bills_once", async () => {
    const user = await anotherUser("ana@example.com");
    const rent = await categoryId(user, "Aluguel");
    const light = await categoryId(user, "Luz");
    const body = {
      opening_balance: "-250.75",
      opening_date: "2026-11-01",
      currency: "EUR",
      bills: [bill(" Aluguel ", "1500", 5, rent), bill("Luz", "120.5", 10, light)],
    };

    const { status, body: onboarded } = await user.post(ONBOARDING, body);

    expect(status, JSON.stringify(onboarded)).toBe(200);
    expect(onboarded.onboarded).toBe(true);
    expect(onboarded.email).toBe("ana@example.com");
    expect((await user.get("/api/auth/me")).body).toEqual(onboarded);
    const settings = (await user.get("/api/settings")).body;
    expect(settings.opening_balance).toBe("-250.75");
    expect(settings.opening_date).toBe("2026-11-01");
    expect(settings.tier_green).toBe("2000.00");
    expect(settings.currency).toBe("EUR");
    const bills = await user.list("/api/bills");
    expect(bills[0]?.name).toBe("Aluguel");
    expect(bills[0]?.amount).toBe("1500.00");
    expect(bills[1]?.category_id).toBe(light);

    const again = await user.post(ONBOARDING, body);
    expect(again.status).toBe(409);
    expect(again.body.type).toBe("urn:soldi:error:already-onboarded");
    expect(await user.list("/api/bills")).toHaveLength(2);
  });

  it("two_concurrent_onboardings_save_the_bills_once", async () => {
    const user = await anotherUser("ana@example.com");
    const light = await categoryId(user, "Luz");
    const body = { opening_balance: "1", opening_date: "2026-11-05", bills: [bill("Luz", "10", 10, light)] };

    const responses = await Promise.all([user.post(ONBOARDING, body), user.post(ONBOARDING, body)]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await user.list("/api/bills")).toHaveLength(1);
  });

  it("bills_are_optional", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body: onboarded } = await user.post(ONBOARDING, {
      opening_balance: "0",
      opening_date: "2026-11-05",
    });

    expect(status, JSON.stringify(onboarded)).toBe(200);
    expect(onboarded.onboarded).toBe(true);
    expect(await user.list("/api/bills")).toEqual([]);
    expect((await user.get("/api/settings")).body.currency).toBe("BRL");
  });

  it("a_bad_field_saves_nothing_and_names_its_path", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const light = await categoryId(ana, "Luz");
    const market = await categoryId(ana, "Mercado");
    const biasLight = await categoryId(bia, "Luz");
    const good = bill("Luz", "10", 10, light);
    const many = Array.from({ length: 51 }, () => good);

    const cases: [string, unknown[], string][] = [
      ["10.555", [good], "opening_balance"],
      ["10", [good, bill("Luz", "0", 10, light)], "bills[1].amount"],
      ["10", [bill("", "1", 10, light)], "bills[0].name"],
      ["10", [bill("Luz", "1", 32, light)], "bills[0].due_day"],
      ["10", [good, bill("Feira", "1", 3, market)], "bills[1].category_id"],
      ["10", [bill("Luz", "1", 3, biasLight)], "bills[0].category_id"],
      ["10", many, "bills"],
      ["10", [good, { name: "Porto", due_day: 10, closing_day: 3, category_id: light }], "bills[1].closing_day"],
      [
        "10",
        [
          good,
          { name: "Fies", amount: "300", due_day: 10, installments: 6, last_month: "2027-01-01", category_id: light },
        ],
        "bills[1].installments",
      ],
    ];
    for (const [openingBalance, bills, field] of cases) {
      const { status, body: problem } = await ana.post(ONBOARDING, {
        opening_balance: openingBalance,
        opening_date: "2026-11-01",
        bills,
      });
      expect(status, `${field}: ${JSON.stringify(problem)}`).toBe(422);
      expect(problem.errors).toMatchObject([{ field }]);
    }

    expect((await ana.get("/api/auth/me")).body.onboarded).toBe(false);
    expect((await ana.get("/api/settings")).body.opening_balance).toBe("0.00");
    expect(await ana.list("/api/bills")).toEqual([]);
  });

  it("a_wrong_shape_is_a_422_and_no_session_a_401", async () => {
    const user = await anotherUser("ana@example.com");

    const missing = await user.post(ONBOARDING, { opening_balance: "1" });
    expect(missing.status).toBe(422);
    expect(missing.body.errors).toMatchObject([{ field: "opening_date" }]);
    const unknown = await user.post(ONBOARDING, {
      opening_balance: "1",
      opening_date: "2026-11-05",
      currency: "JPY",
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors).toMatchObject([{ field: "currency" }]);
    expect((await send({ method: "POST", url: ONBOARDING, payload: {} })).statusCode).toBe(401);
  });

  it("the_opening_date_stays_from_2000_to_2100", async () => {
    const user = await anotherUser("ana@example.com");

    for (const date of ["1999-12-31", "2101-01-01"]) {
      const { status, body } = await user.post(ONBOARDING, { opening_balance: "1", opening_date: date });
      expect(status, date).toBe(422);
      expect(body.errors, date).toMatchObject([{ field: "opening_date" }]);
    }
  });

  it("a_nested_unknown_or_missing_bill_field_is_named_by_its_own_key", async () => {
    const user = await anotherUser("ana@example.com");
    const light = await categoryId(user, "Luz");
    const onboard = (bills: unknown[]) =>
      user.post(ONBOARDING, { opening_balance: "1", opening_date: "2026-11-05", bills });

    const unknown = await onboard([{ ...bill("Luz", "1", 1, light), foo: 1 }]);
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors).toMatchObject([{ field: "foo" }]);
    const missing = await onboard([{ amount: "1", due_day: 1, category_id: light }]);
    expect(missing.status).toBe(422);
    expect(missing.body.errors).toMatchObject([{ field: "name" }]);
  });

  it("onboarding_bills_count_toward_the_300_of_the_account", async () => {
    const user = await anotherUser("ana@example.com");
    const light = await categoryId(user, "Luz");
    await db().execute(sql`
      INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, active_since, auto_paid_through)
      SELECT user_id, id, 'Luz ' || number, 10, 5, '2026-11-01', '2026-11-01'
      FROM categories CROSS JOIN generate_series(1, 299) AS number WHERE id = ${light}::uuid`);
    const withBills = (count: number) => ({
      opening_balance: "1",
      opening_date: "2026-11-05",
      bills: Array.from({ length: count }, (_, index) => bill(`Luz ${index}`, "10", 10, light)),
    });

    const refused = await user.post(ONBOARDING, withBills(2));

    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.type).toBe("urn:soldi:error:bill-limit");
    expect((await user.post(ONBOARDING, withBills(1))).status).toBe(200);
  });
});
