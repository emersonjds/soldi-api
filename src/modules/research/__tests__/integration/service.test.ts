import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDatabase } from "../../../../../test/database.ts";
import * as research from "../../service.ts";

type Spenders = {
  category: string;
  categoryKind: string;
  kind: string;
  dates: string[];
  granted: boolean | null;
  currency: string;
  underSavings: boolean;
  paysFatura: boolean;
};

const MONTH = "2026-11";

/** Spent by the people every test starts with: a category whose spenders share one band is never published. */
const OTHER_BAND_AMOUNT = "1500.00";
const OTHER_BAND_START = "1000";

let testDatabase: Awaited<ReturnType<typeof createTestDatabase>>;

beforeAll(async () => {
  testDatabase = await createTestDatabase();
});

afterAll(async () => {
  await testDatabase.drop();
});

beforeEach(async () => {
  vi.stubEnv("SOLDI_TEST_CLOCK", "1");
  vi.stubEnv("SOLDI_TODAY", "2026-12-10");
  await testDatabase.db.execute(sql`TRUNCATE users, research_results CASCADE`);
  for (const category of ["Mercado", "Presentes", "Pets"]) await addSpenders(100, OTHER_BAND_AMOUNT, { category });
  for (const category of ["Aluguel", "Cartão", "Luz"]) {
    await addSpenders(100, OTHER_BAND_AMOUNT, { category, categoryKind: "bill" });
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** New people, each with `amount` spent on each of `dates` in one category, tracked since 2026-01-01. */
const addSpenders = async (people: number, amount: string, options: Partial<Spenders> = {}) => {
  const {
    category = "Mercado",
    categoryKind = "daily",
    kind = categoryKind,
    dates = ["2026-11-15"],
    granted = true,
    currency = "BRL",
    underSavings = false,
    paysFatura = false,
  } = options;
  await testDatabase.db.execute(sql`
    WITH person AS (
      INSERT INTO users (email, name) SELECT gen_random_uuid() || '@soldi.test', 'Ana' FROM generate_series(1, ${people}::int)
      RETURNING id
    ), setting AS (
      INSERT INTO settings (user_id, currency, opening_date) SELECT id, ${currency}, '2026-01-01' FROM person
    ), consent AS (
      INSERT INTO consent_events (user_id, purpose, granted, policy_version)
      SELECT id, 'research', ${granted}::bool, '2026-10-01' FROM person WHERE ${granted}::bool IS NOT NULL
    ), savings AS (
      INSERT INTO categories (user_id, name, kind, icon, color, is_savings)
      SELECT id, 'Economia', 'bill', 'piggy-bank', 'cat-13', true FROM person WHERE ${underSavings}::bool
      RETURNING id, user_id
    ), category AS (
      INSERT INTO categories (user_id, name, kind, icon, color, parent_id)
      SELECT person.id, ${category}, ${categoryKind}, 'tag', 'cat-1', savings.id
      FROM person LEFT JOIN savings ON savings.user_id = person.id
      RETURNING id, user_id
    ), card AS (
      INSERT INTO recurring_bills (user_id, category_id, name, due_day, closing_day)
      SELECT user_id, id, 'Porto', 10, 3 FROM category WHERE ${paysFatura}::bool
      RETURNING id, user_id
    )
    INSERT INTO transactions (user_id, category_id, date, amount, kind, recurring_bill_id)
    SELECT category.user_id, category.id, day, ${amount}::numeric, ${kind}, card.id
    FROM category LEFT JOIN card ON card.user_id = category.user_id
    CROSS JOIN UNNEST(${sql.param(dates)}::date[]) AS day`);
};

const decide = (granted: boolean) =>
  testDatabase.db.execute(sql`
    INSERT INTO consent_events (user_id, purpose, granted, policy_version)
    SELECT id, 'research', ${granted}, '2026-10-01' FROM users`);

const stored = (audience: research.Audience = "public", month = MONTH) =>
  research.categorySpending(testDatabase.db, { month, audience });

/** The figures of a month nobody asked for yet. */
const spending = async (audience?: research.Audience, month?: string) => {
  await testDatabase.db.execute(sql`TRUNCATE research_results`);
  return stored(audience, month);
};

const published = async (audience?: research.Audience) =>
  (await spending(audience)).categories
    .filter(({ bands }) => bands.some(({ from, share }) => from !== OTHER_BAND_START && share !== "suppressed"))
    .map(({ category }) => category);

describe("categorySpending", () => {
  it("answers_bands_and_rounded_shares_and_nothing_else", async () => {
    await addSpenders(62, "99.99", { category: "Transporte" });
    await addSpenders(138, "100.00", { category: "Transporte" });

    expect(await spending()).toEqual({
      month: MONTH,
      audience: "public",
      currency: "BRL",
      categories: [
        {
          category: "Transporte",
          bands: [
            { from: "0", below: "100", share: 30 },
            { from: "100", below: "500", share: 70 },
            { from: "500", below: "1000", share: "suppressed" },
            { from: "1000", below: "3000", share: "suppressed" },
            { from: "3000", below: null, share: "suppressed" },
          ],
        },
      ],
    });
  });

  it("is_the_only_function_of_the_service", () => {
    expect(Object.keys(research)).toEqual(["categorySpending"]);
  });

  it("publishes_from_50_people_for_the_public", async () => {
    await addSpenders(49, "20.00");
    expect(await published()).toEqual([]);

    await addSpenders(1, "20.00");
    expect(await published()).toEqual(["Mercado"]);
  });

  it("publishes_from_1000_people_for_an_audience_with_a_customer_base", async () => {
    await addSpenders(1000, OTHER_BAND_AMOUNT);
    await addSpenders(999, "20.00");
    expect(await published("customer-base")).toEqual([]);

    await addSpenders(1, "20.00");
    expect(await published("customer-base")).toEqual(["Mercado"]);
  });

  it("counts_a_person_once_and_bands_the_sum_of_the_month", async () => {
    await addSpenders(49, "60.00", { dates: ["2026-11-01", "2026-11-30"] });
    expect(await published()).toEqual([]);

    await addSpenders(1, "60.00", { dates: ["2026-11-01", "2026-11-30"] });
    const [mercado] = (await spending()).categories;
    expect(mercado?.bands.map(({ share }) => share)).toEqual(["suppressed", 35, "suppressed", 65, "suppressed"]);
  });

  it("follows_the_latest_consent_decision_at_run_time", async () => {
    await addSpenders(50, "20.00", { granted: null });
    expect(await published()).toEqual([]);

    await decide(true);
    expect(await published()).toEqual(["Mercado"]);

    await decide(false);
    expect(await published()).toEqual([]);

    await decide(true);
    expect(await published()).toEqual(["Mercado"]);
  });

  it("reads_a_grant_and_a_revocation_of_the_same_instant_as_revoked", async () => {
    await addSpenders(50, "20.00", { granted: null });
    for (const granted of [true, false, true]) {
      await testDatabase.db.execute(sql`
        INSERT INTO consent_events (user_id, purpose, granted, policy_version, created_at)
        SELECT id, 'research', ${granted}, '2026-10-01', '2100-01-01T12:00:00Z' FROM users`);
    }

    expect(await published()).toEqual([]);
  });

  it("counts_a_person_once_across_two_categories_of_the_same_name", async () => {
    await addSpenders(49, "60.00");
    await testDatabase.db.execute(sql`
      WITH archived AS (
        INSERT INTO categories (user_id, name, kind, icon, color, archived_at)
        SELECT user_id, name, kind, icon, color, now() FROM categories RETURNING id, user_id
      )
      INSERT INTO transactions (user_id, category_id, date, amount, kind)
      SELECT user_id, id, '2026-11-20', 60, 'daily' FROM archived`);

    expect(await published()).toEqual([]);
  });

  it("leaves_one_revoked_person_out_of_the_minimum", async () => {
    await addSpenders(49, "20.00");
    await addSpenders(1, "20.00", { granted: false });

    expect(await published()).toEqual([]);
  });

  it("leaves_out_people_whose_currency_is_not_brl", async () => {
    await addSpenders(49, "20.00");
    await addSpenders(10, "20.00", { currency: "USD" });

    expect(await published()).toEqual([]);
  });

  it("names_only_the_categories_that_come_ready", async () => {
    await addSpenders(50, "20.00", { category: "Aluguel", categoryKind: "bill" });
    await addSpenders(50, "20.00", { category: "Dívida com o João" });
    await addSpenders(50, "20.00", { category: "Mercado", categoryKind: "bill" });
    await addSpenders(50, "20.00", { category: "mercado" });

    expect(await published()).toEqual(["Aluguel"]);
  });

  it("counts_only_what_gastos_counts_in_the_month", async () => {
    await addSpenders(49, "20.00");
    await addSpenders(10, "20.00", { dates: ["2026-10-31", "2026-12-01"] });
    await addSpenders(50, "20.00", { category: "Aluguel", categoryKind: "bill", underSavings: true });
    await addSpenders(50, "20.00", { category: "Cartão", categoryKind: "bill", paysFatura: true });
    await addSpenders(50, "20.00", { category: "Salário", categoryKind: "income" });
    await addSpenders(50, "20.00", { category: "Presentes", kind: "income" });
    await addSpenders(50, "20.00", { category: "Pets" });
    await testDatabase.db.execute(sql`
      UPDATE transactions SET cofrinho_id = category_id
      WHERE category_id IN (SELECT id FROM categories WHERE name = 'Pets')`);
    expect(await published()).toEqual([]);

    await addSpenders(50, "20.00", { category: "Luz", categoryKind: "bill" });
    await testDatabase.db.execute(sql`UPDATE settings SET opening_date = '2026-11-16'`);
    expect(await published()).toEqual([]);
  });

  it("refuses_anything_but_a_finished_month", async () => {
    for (const month of ["2026-12", "2027-01", "2026-11-01", "2026", "2026-13", ""]) {
      await expect(spending("public", month), month).rejects.toMatchObject({
        problem: { status: 422, errors: [{ field: "month" }] },
      });
    }
  });

  it("finishes_a_month_at_midnight_in_sao_paulo", async () => {
    vi.stubEnv("SOLDI_TEST_CLOCK", undefined);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T02:59:59Z") });
    await expect(spending()).rejects.toMatchObject({ problem: { status: 422 } });

    vi.setSystemTime(new Date("2026-12-01T03:00:00Z"));
    expect(await spending()).toMatchObject({ month: MONTH, categories: [] });
  });

  it("answers_the_first_result_after_a_revocation_and_a_new_entry", async () => {
    await addSpenders(50, "20.00");
    const first = await stored();
    expect(first.categories.map(({ category }) => category)).toEqual(["Mercado"]);

    await decide(false);
    await addSpenders(200, "20.00", { category: "Pets" });
    expect(await stored()).toEqual(first);
  });

  it("keeps_an_empty_result_too", async () => {
    expect((await stored()).categories).toEqual([]);

    await addSpenders(50, "20.00");
    expect((await stored()).categories).toEqual([]);
  });

  it("releases_a_month_to_one_audience_only", async () => {
    await stored("public");

    await expect(stored("customer-base")).rejects.toMatchObject({ problem: { status: 409 } });
    expect(await stored("public")).toMatchObject({ audience: "public" });
    expect(await stored("customer-base", "2026-10")).toMatchObject({ audience: "customer-base", month: "2026-10" });
  });

  it("gives_simultaneous_first_runs_one_audience", async () => {
    const runs = await Promise.allSettled([
      stored("public"),
      stored("customer-base"),
      stored("public"),
      stored("customer-base"),
    ]);

    const audiences = runs.flatMap((run) => (run.status === "fulfilled" ? [run.value.audience] : []));
    expect(audiences).toHaveLength(2);
    expect(new Set(audiences).size).toBe(1);
  });

  it("answers_the_stored_result_when_a_simultaneous_run_ends_first", async () => {
    const categories = [{ category: "Pets", bands: [{ from: "0", below: "100", share: 60 }] }];
    const { answer } = await testDatabase.db.transaction(async (otherRun) => {
      await otherRun.execute(sql`
        INSERT INTO research_results (month, audience, categories)
        VALUES ('2026-11-01', 'public', ${JSON.stringify(categories)}::jsonb)`);
      const waiting = stored();
      await vi.waitFor(async () => {
        const { rows } = await testDatabase.db.execute(sql`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(rows).toHaveLength(1);
      });
      return { answer: waiting };
    });

    expect((await answer).categories).toEqual(categories);
  });

  it("does_not_store_a_month_that_is_not_finished", async () => {
    await expect(stored("public", "2026-12")).rejects.toMatchObject({ problem: { status: 422 } });

    vi.stubEnv("SOLDI_TODAY", "2027-01-01");
    await addSpenders(50, "20.00", { dates: ["2026-12-15"] });
    await addSpenders(100, OTHER_BAND_AMOUNT, { dates: ["2026-12-15"] });
    expect((await stored("public", "2026-12")).categories).toHaveLength(1);
  });
});
