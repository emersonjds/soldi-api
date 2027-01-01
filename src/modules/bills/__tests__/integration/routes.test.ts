import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { lineOf, type Session } from "../../../../../test/harness.ts";
import { cardLedger } from "../../../../shared/db/faturas.ts";
import { recordingMailer } from "../../../../shared/mail/mail.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import {
  addDays,
  firstField,
  type Row,
  slug,
  TRANSACTIONS,
  useTransactions,
} from "../../../transactions/__tests__/integration/helpers.ts";
import { insertAll } from "../../repository.ts";
import { autoPay, updateBill } from "../../service.ts";

const {
  db,
  send,
  anotherUser,
  buildWith,
  categoryId,
  openAt,
  created: entry,
  month,
  withdraw,
  balanceOf,
  createReserva,
  waiting,
  commit,
  holding,
  holdSeries,
  behind,
} = useTransactions();

const BILLS = "/api/bills";
const NIL = "00000000-0000-0000-0000-000000000000";

const addMonths = (first: string, months: number): string =>
  new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 10);

const today = (): string => todaySaoPaulo();
const thisMonth = (): string => `${today().slice(0, 7)}-01`;
const previousMonth = (): string => addMonths(thisMonth(), -1);
const nextMonth = (): string => addMonths(thisMonth(), 1);
const twoMonthsBack = (): string => addMonths(thisMonth(), -2);
const monthText = (first: string): string => first.slice(0, 7);

const billUri = (bill: Row): string => `${BILLS}/${String(bill.id)}`;
const payUri = (bill: Row): string => `${billUri(bill)}/pay`;
const entryUri = (row: Row): string => `${TRANSACTIONS}/${String(row.id)}`;
const fromEntry = (row: Row): string => `${BILLS}?transaction_id=${String(row.id)}`;
const monthUri = (bill: Row, first: string): string => `${billUri(bill)}/months/${monthText(first)}`;

const rent = (category: string): Row => ({ name: " Aluguel ", amount: "2259.56", due_day: 5, category_id: category });
const porto = (category: string): Row => ({ name: "Porto", due_day: 10, closing_day: 3, category_id: category });
const fies = (category: string, lastMonth: string): Row => ({
  name: "Fies",
  amount: "300",
  due_day: 10,
  category_id: category,
  installments: 6,
  last_month: lastMonth,
});
const uncategorizedCard = (): Row => ({ name: "Porto", due_day: 10, closing_day: 3 });
const dropPlan = (): Row => ({ installments: null, last_month: null });

const create = async (user: Session, body: Row): Promise<Row> => {
  const { status, body: bill } = await user.post(BILLS, body);
  expect(status, JSON.stringify(bill)).toBe(201);
  return bill;
};

const userId = async (user: Session): Promise<string> => String((await user.get("/api/auth/me")).body.id);

const expectInvalid = (response: { status: number; body: Row }, field: string, context = "") => {
  expect(response.status, `${context} ${JSON.stringify(response.body)}`).toBe(422);
  expect(firstField(response.body), context).toBe(field);
};

const expectRule = (response: { status: number; body: Row }, rule: string) => {
  expect(response.status, JSON.stringify(response.body)).toBe(422);
  expect(slug(response.body)).toBe(rule);
};

const monthView = async (user: Session, first: string): Promise<Row> => {
  const { status, body } = await user.get(`/api/months/${monthText(first)}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

const rowsOf = (view: Row): Row[] => view.bills_of_month as Row[];

const billIdsIn = async (user: Session, first: string): Promise<[unknown, boolean][]> =>
  rowsOf(await monthView(user, first)).map((row) => [row.bill_id, row.paid === true]);

const rowDue = async (user: Session, first: string, due: string): Promise<Row> =>
  rowsOf(await monthView(user, first)).find((row) => row.due_date === due) ?? {};

const scalar = async (statement: ReturnType<typeof sql>): Promise<unknown> => {
  const { rows } = await db().execute<{ value: unknown }>(statement);
  return rows[0]?.value;
};

const storedMonthOf = (paid: Row): Promise<unknown> =>
  scalar(sql`SELECT bill_month::text AS value FROM transactions WHERE id = ${String(paid.id)}::uuid`);

const activeSince = (): Promise<unknown> => scalar(sql`SELECT active_since::text AS value FROM recurring_bills`);

const setActiveSince = async (date: string) => {
  await db().execute(sql`UPDATE recurring_bills SET active_since = ${date}::date`);
};

const endLastMonth = async () => {
  await db().execute(
    sql`UPDATE recurring_bills SET last_month = ${previousMonth()}::date WHERE last_month IS NOT NULL`,
  );
};

const setAutoPaidThrough = async (date: string) => {
  await db().execute(sql`UPDATE recurring_bills SET auto_paid_through = ${date}::date`);
};

const autoPaidThrough = (bill: Row): Promise<unknown> =>
  scalar(sql`SELECT auto_paid_through::text AS value FROM recurring_bills WHERE id = ${String(bill.id)}::uuid`);

const owingSince = async (since: string) => {
  await db().execute(
    sql`UPDATE recurring_bills SET active_since = ${since}::date, auto_paid_through = ${since}::date - 1`,
  );
};

const autoPayOn = async (user: Session, on: string) => {
  await autoPay(db(), await userId(user), on);
};

const paymentsOf = async (bill: Row): Promise<[string, string][]> => {
  const { rows } = await db().execute<{ date: string; amount: string }>(sql`
    SELECT date::text AS date, amount::text AS amount FROM transactions
    WHERE recurring_bill_id = ${String(bill.id)}::uuid ORDER BY date, amount`);
  return rows.map((row) => [row.date, row.amount]);
};

const paidOn = (dates: string[], amount: string): [string, string][] => dates.map((date) => [date, amount]);

const rentBehind = async (user: Session): Promise<Row> => {
  await openAt(user, "1000", twoMonthsBack());
  const bill = await create(user, {
    name: "Aluguel",
    amount: "1500",
    due_day: 1,
    category_id: await categoryId(user, "Aluguel"),
  });
  await owingSince(previousMonth());
  return bill;
};

const openedWithRent = async (): Promise<[Session, Row]> => {
  const ana = await anotherUser("ana@example.com");
  await openAt(ana, "1000", "2026-11-01");
  return [ana, await create(ana, rent(await categoryId(ana, "Aluguel")))];
};

const openedWithLuz = async (opening: string): Promise<[Session, Row]> => {
  const ana = await anotherUser("ana@example.com");
  await openAt(ana, "1000", opening);
  const light = { name: "Luz", amount: "100", due_day: 28, variable: true };
  return [ana, await create(ana, { ...light, category_id: await categoryId(ana, "Aluguel") })];
};

const payMonth = (user: Session, bill: Row, first: string, body: Row) =>
  user.post(`${payUri(bill)}?month=${monthText(first)}`, body);

const unpayMonth = (user: Session, bill: Row, first: string) =>
  user.delete(`${payUri(bill)}?month=${monthText(first)}`);

const paidMonth = async (user: Session, bill: Row, first: string, body: Row): Promise<Row> => {
  const { status, body: paid } = await payMonth(user, bill, first, body);
  expect(status, JSON.stringify(paid)).toBe(201);
  return paid;
};

const anaWithRent = async (): Promise<[Session, Row]> => {
  const ana = await anotherUser("ana@example.com");
  await openAt(ana, "1000", thisMonth());
  return [ana, await create(ana, rent(await categoryId(ana, "Aluguel")))];
};

const monthRows = async (bill: Row): Promise<[string, unknown, boolean][]> => {
  const { rows } = await db().execute<{ month: string; amount: string | null; skipped: boolean }>(sql`
    SELECT month::text AS month, amount::text AS amount, skipped FROM bill_months
    WHERE bill_id = ${String(bill.id)}::uuid ORDER BY month`);
  return rows.map((row) => [row.month, row.amount, row.skipped]);
};

/** Any HTTP request would run the catch-up first. */
const setMonthRow = async (bill: Row, first: string, amount: string | null, skipped: boolean) => {
  await db().execute(sql`
    INSERT INTO bill_months (user_id, bill_id, month, amount, skipped)
    SELECT user_id, id, ${first}::date, ${amount}::numeric, ${skipped} FROM recurring_bills
    WHERE id = ${String(bill.id)}::uuid`);
};

/** As `lockEntries` takes it. */
const holdEntries = (id: string): Promise<PoolClient> =>
  holding("SELECT pg_advisory_xact_lock(hashtextextended('entries:' || $1::text, 0))", [id]);

/** As `lockSettings` takes it. */
const holdSettings = (id: string): Promise<PoolClient> =>
  holding("SELECT 1 FROM settings WHERE user_id = $1 FOR UPDATE", [id]);

/** From a connection of its own. */
const entriesFree = async (id: string): Promise<boolean> => {
  const { rows } = await db().execute<{ free: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtextextended('entries:' || ${id}::text, 0)) AS free`,
  );
  return rows[0]?.free === true;
};

const NOVEMBER = "2026-11-01";
const DECEMBER = "2026-12-01";

const onDay = (day: string) => {
  vi.stubEnv("SOLDI_TEST_CLOCK", "1");
  vi.stubEnv("SOLDI_TODAY", day);
};

const openedOn = async (opening: string): Promise<Session> => {
  onDay(opening);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const ana = await anotherUser("ana@example.com");
  await openAt(ana, "1000", opening);
  return ana;
};

/** D55: the user caught up now, so the auth hook's catch-up of a later request takes no lock. */
const caughtUp = async (user: Session): Promise<string> => {
  const id = await userId(user);
  await autoPay(db(), id, today());
  return id;
};

const cardGroups = async (user: Session): Promise<unknown[][]> =>
  (await user.list("/api/categories"))
    .filter((category) => category.is_card_group === true)
    .map((category) => [category.id, category.name, category.icon, category.color]);

const archiveCardGroup = async (user: Session) => {
  expect((await user.delete(`/api/categories/${await categoryId(user, "Cartão")}`)).status).toBe(204);
};

const seriesMember = async (user: Session, of: string): Promise<Row> => {
  const found = (await month(user, of)).find((row) => row.series !== null);
  if (found === undefined) throw new Error(`no series member in ${of}`);
  return found;
};

describe("bills", () => {
  it("bills_list_only_the_callers_bills", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const light = await categoryId(ana, "Luz");
    await insertAll(db(), await userId(ana), [
      {
        name: "Luz",
        amount: "120.5",
        due_day: 10,
        category_id: light,
        closing_day: null,
        installments: null,
        last_month: null,
        variable: false,
      },
    ]);

    const { status, body } = await ana.get(BILLS);

    expect(status).toBe(200);
    expect(body[0]).toMatchObject({ name: "Luz", amount: "120.50", due_day: 10, category_id: light, active: true });
    expect((await bia.get(BILLS)).body).toEqual([]);
  });

  it("bills_need_a_session", async () => {
    const uri = `${BILLS}/${NIL}`;
    for (const [method, url, payload] of [
      ["GET", BILLS, undefined],
      ["POST", BILLS, {}],
      ["PATCH", uri, {}],
      ["DELETE", uri, undefined],
      ["POST", `${uri}/pay`, { date: "2026-11-05" }],
      ["DELETE", `${uri}/pay?month=2026-11`, undefined],
    ] as const) {
      const response = await send({ method, url, ...(payload !== undefined && { payload }) });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it("a_created_bill_is_listed_by_due_day", async () => {
    const ana = await anotherUser("ana@example.com");
    const light = await categoryId(ana, "Luz");
    const housing = await categoryId(ana, "Aluguel");

    await create(ana, { name: "Luz", amount: "120", due_day: 10, category_id: light });
    const created = await create(ana, rent(housing));

    expect(created).toMatchObject({
      name: "Aluguel",
      amount: "2259.56",
      due_day: 5,
      category_id: housing,
      active: true,
    });
    const listed = await ana.list(BILLS);
    expect(listed[0]).toEqual(created);
    expect(listed[1]?.name).toBe("Luz");
  });

  it("sol152_a_conta_fixa_keeps_variable_and_a_card_refuses_it", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", thisMonth());
    const light = await categoryId(ana, "Luz");

    const luz = await create(ana, { name: "Luz", amount: "180", due_day: 25, category_id: light, variable: true });
    const fixed = await create(ana, { name: "Psicóloga", amount: "300", due_day: 10, category_id: light });

    expect([luz.variable, fixed.variable]).toEqual([true, false]);
    expect((await ana.list(BILLS))[1]?.variable).toBe(true);
    const row = rowsOf(await monthView(ana, thisMonth())).find((each) => each.bill_id === luz.id);
    expect(row?.variable).toBe(true);
    const patched = await ana.patch(billUri(luz), { variable: false });
    expect([patched.status, patched.body.variable]).toEqual([200, false]);
    expectInvalid(await ana.post(BILLS, { name: "Porto", due_day: 10, closing_day: 3, variable: true }), "variable");
  });

  it("create_checks_each_field_and_rule_11", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const housing = await categoryId(ana, "Aluguel");
    const market = await categoryId(ana, "Mercado");
    const theirs = await categoryId(bia, "Aluguel");
    const pets = await categoryId(ana, "Seguro");
    await ana.delete(`/api/categories/${pets}`);
    const body = (name: string, amount: string, dueDay: number, category: string): Row => ({
      name,
      amount,
      due_day: dueDay,
      category_id: category,
    });

    for (const [input, field] of [
      [body(" ", "10", 5, housing), "name"],
      [body("Luz", "0", 5, housing), "amount"],
      [body("Luz", "1.001", 5, housing), "amount"],
      [body("Luz", "10", 0, housing), "due_day"],
      [body("Luz", "10", 32, housing), "due_day"],
      [body("Luz", "10", 5, market), "category_id"],
      [body("Luz", "10", 5, theirs), "category_id"],
      [body("Luz", "10", 5, pets), "category_id"],
      [body("Luz", "10", 5, NIL), "category_id"],
    ] as const) {
      expectInvalid(await ana.post(BILLS, input), field, JSON.stringify(input));
    }
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("patch_changes_the_given_fields_and_inactive_bills_leave_the_default_list", async () => {
    const ana = await anotherUser("ana@example.com");
    const housing = await categoryId(ana, "Aluguel");
    const condo = await categoryId(ana, "Condomínio");
    const uri = billUri(await create(ana, rent(housing)));

    const { status, body: changed } = await ana.patch(uri, {
      name: "Casa",
      amount: "2300",
      due_day: 31,
      category_id: condo,
    });
    expect(status, JSON.stringify(changed)).toBe(200);
    expect(changed).toMatchObject({ name: "Casa", amount: "2300.00", due_day: 31, category_id: condo });
    expect((await ana.patch(uri, {})).body).toEqual(changed);

    const paused = await ana.patch(uri, { active: false });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ active: false, last_month: thisMonth() });
    expect((await ana.get(BILLS)).body).toEqual([paused.body]);
    await endLastMonth();
    expect((await ana.get(BILLS)).body).toEqual([]);
    expect((await ana.list(`${BILLS}?include_inactive=true`))[0]?.last_month).toBe(previousMonth());

    for (const [body, field] of [
      [{ amount: "-1" }, "amount"],
      [{ due_day: 40 }, "due_day"],
      [{ name: "" }, "name"],
      [{ category_id: await categoryId(ana, "Mercado") }, "category_id"],
    ] as const) {
      expectInvalid(await ana.patch(uri, body), field, JSON.stringify(body));
    }
  });

  it("d13_a_bill_owes_from_today_when_created_or_resumed", async () => {
    const ana = await anotherUser("ana@example.com");
    const uri = billUri(await create(ana, rent(await categoryId(ana, "Aluguel"))));
    expect(await activeSince()).toBe(today());
    await setActiveSince("2026-01-01");

    await ana.patch(uri, { name: "Casa", active: true });
    expect(await activeSince()).toBe("2026-01-01");
    await ana.patch(uri, { active: false });
    const sameMonth = await ana.patch(uri, { active: true });
    expect(await activeSince()).toBe("2026-01-01");
    expect(sameMonth.body.last_month).toBeNull();
    await ana.patch(uri, { active: false });
    await endLastMonth();
    const { status, body: resumed } = await ana.patch(uri, { active: true });

    expect(status, JSON.stringify(resumed)).toBe(200);
    expect(resumed).toMatchObject({ active: true, last_month: null });
    expect(await activeSince()).toBe(today());
  });

  it("d17_a_stopped_fixo_turned_parcelado_owes_from_today", async () => {
    const ana = await anotherUser("ana@example.com");
    const uri = billUri(await create(ana, rent(await categoryId(ana, "Aluguel"))));
    await ana.patch(uri, { active: false });
    await endLastMonth();
    await setActiveSince("2026-01-01");

    const { status, body: plan } = await ana.patch(uri, { installments: 3, last_month: addMonths(thisMonth(), 2) });

    expect(status, JSON.stringify(plan)).toBe(200);
    expect(plan.active).toBe(true);
    expect(await activeSince()).toBe(today());
  });

  it("d35_a_stopped_bill_pays_its_own_months_and_refuses_later_ones", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "1000", "2026-11-01");
    await openAt(bia, "0", "2026-11-01");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const theirs = await create(bia, rent(await categoryId(bia, "Aluguel")));

    const stopped = await ana.patch(billUri(bill), { active: false });
    expect(stopped.body.last_month).toBe(thisMonth());
    expectRule(await ana.post(payUri(bill), { date: nextMonth() }), "bill-ended");
    const paid = await ana.post(payUri(bill), { date: today() });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const theirsPaid = await bia.post(payUri(theirs), { date: nextMonth() });
    expect(theirsPaid.status, JSON.stringify(theirsPaid.body)).toBe(201);
    expect((await bia.list(BILLS))[0]?.last_month).toBeNull();
  });

  it("d35_parar_after_paying_ahead_ends_at_the_paid_month", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    await ana.post(payUri(bill), { date: nextMonth() });

    const { status, body: stopped } = await ana.patch(billUri(bill), { active: false });

    expect(status, JSON.stringify(stopped)).toBe(200);
    expect(stopped.last_month).toBe(nextMonth());
  });

  it("sol231_parar_waits_for_a_pay_ahead_in_flight", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const lock = await holdSettings(await caughtUp(ana));
    const pay = ana.post(payUri(bill), { date: nextMonth() });
    const stop = (async () => {
      await waiting(1);
      return ana.patch(billUri(bill), { active: false });
    })();

    const stopped = await behind(lock, 2, stop);
    const paid = await pay;

    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    expect(stopped.body.last_month).toBe(nextMonth());
  });

  it("sol231_parar_holds_no_entry_lock_while_it_waits_on_settings", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const id = await caughtUp(ana);
    const lock = await holdSettings(id);
    const stop = ana.patch(billUri(bill), { active: false });

    let free: boolean;
    try {
      await waiting(1);
      free = await entriesFree(id);
    } finally {
      await commit(lock);
    }
    const stopped = await stop;

    expect(free).toBe(true);
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
  });

  it("sol231_a_pay_ahead_queued_behind_parar_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const lock = await holdSettings(await caughtUp(ana));
    const stop = ana.patch(billUri(bill), { active: false });
    const pay = (async () => {
      await waiting(1);
      return ana.post(payUri(bill), { date: nextMonth() });
    })();

    const paid = await behind(lock, 2, pay);
    const stopped = await stop;

    expect(stopped.status, JSON.stringify(stopped.body)).toBe(200);
    expect(stopped.body.last_month).toBe(thisMonth());
    expectRule(paid, "bill-ended");
    expect(await month(ana, monthText(nextMonth()))).toEqual([]);
  });

  it("d35_a_parcelado_bill_edits_its_plan_but_never_hides_a_paid_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const ahead = (months: number) => addMonths(thisMonth(), months);
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), ahead(2)));
    const fixo = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const theirs = await create(bia, rent(await categoryId(bia, "Aluguel")));
    await ana.post(payUri(plan), { date: ahead(1) });
    const uri = billUri(plan);

    for (const [body, field] of [
      [{ installments: 6, last_month: previousMonth() }, "last_month"],
      [{ installments: 6, last_month: ahead(0) }, "last_month"],
      [{ installments: 6 }, "last_month"],
      [{ active: false }, "active"],
    ] as const) {
      expectInvalid(await ana.patch(uri, body), field, JSON.stringify(body));
    }
    const shorter = await ana.patch(uri, { installments: 4, last_month: ahead(1) });
    expect(shorter.status, JSON.stringify(shorter.body)).toBe(200);
    expect(shorter.body).toMatchObject({ installments: 4, last_month: ahead(1), active: true });
    const turned = await ana.patch(billUri(fixo), { installments: 6, last_month: ahead(2) });
    expect(turned.status, JSON.stringify(turned.body)).toBe(200);
    expect(turned.body).toMatchObject({ installments: 6, last_month: ahead(2) });
    expectInvalid(
      await ana.post(BILLS, {
        ...porto(await categoryId(ana, "Cartão")),
        installments: 6,
        last_month: ahead(2),
      }),
      "installments",
    );
    expect((await bia.get(BILLS)).body).toEqual([theirs]);
  });

  it("d35_a_plan_never_comes_with_ativa", async () => {
    const ana = await anotherUser("ana@example.com");
    const fixo = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const last = addMonths(thisMonth(), 2);

    for (const active of [false, true]) {
      expectInvalid(await ana.patch(billUri(fixo), { active, installments: 6, last_month: last }), "active");
    }
    expect((await ana.get(BILLS)).body).toEqual([fixo]);
  });

  it("d35_a_card_still_has_no_pause", async () => {
    const ana = await anotherUser("ana@example.com");
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));

    expectInvalid(await ana.patch(billUri(card), { active: false }), "active");
    expect((await ana.get(BILLS)).body).toEqual([card]);
    expect(card.last_month).toBeNull();
  });

  it("sol161_a_running_parcelada_becomes_a_fixa_with_no_end", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), addMonths(thisMonth(), 2)));
    await setActiveSince("2026-01-01");
    expect(await billIdsIn(ana, addMonths(thisMonth(), 3))).toEqual([]);

    const { status, body: fixa } = await ana.patch(billUri(plan), dropPlan());

    expect(status, JSON.stringify(fixa)).toBe(200);
    expect(fixa).toMatchObject({ installments: null, last_month: null, active: true });
    expect(await activeSince()).toBe("2026-01-01");
    expect(await billIdsIn(ana, addMonths(thisMonth(), 3))).toEqual([[plan.id, false]]);
  });

  it("sol161_a_parcelada_ending_this_month_owes_next_month", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", thisMonth());
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), thisMonth()));
    await setActiveSince("2026-01-01");
    expect(await billIdsIn(ana, nextMonth())).toEqual([]);

    const { status, body: fixa } = await ana.patch(billUri(plan), dropPlan());

    expect(status, JSON.stringify(fixa)).toBe(200);
    expect(fixa.last_month).toBeNull();
    expect(await activeSince()).toBe("2026-01-01");
    expect(await billIdsIn(ana, nextMonth())).toEqual([[plan.id, false]]);
    expect(await billIdsIn(ana, thisMonth())).toEqual([[plan.id, false]]);
  });

  it("sol161_an_ended_parcelada_owes_from_today", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-01-01");
    const internet = await categoryId(ana, "Internet");
    const uri = billUri(await create(ana, fies(internet, addMonths(thisMonth(), 2))));
    await endLastMonth();
    await setActiveSince("2026-01-01");
    await db().execute(sql`UPDATE categories SET kind = 'daily', color = 'cat-24' WHERE id = ${internet}::uuid`);

    expectInvalid(await ana.patch(uri, dropPlan()), "category_id");
    expect((await ana.list(`${BILLS}?include_inactive=true`))[0]?.installments).toBe(6);

    const { status, body: fixa } = await ana.patch(uri, { ...dropPlan(), category_id: await categoryId(ana, "Luz") });

    expect(status, JSON.stringify(fixa)).toBe(200);
    expect(fixa).toMatchObject({ installments: null, last_month: null, active: true });
    expect(await activeSince()).toBe(today());
    const [last] = rowsOf(await monthView(ana, previousMonth()));
    expect([last?.overdue, last?.lands_on]).toEqual([false, null]);
    expect(await billIdsIn(ana, nextMonth())).toEqual([[fixa.id, false]]);
  });

  it("sol161_dropping_the_plan_keeps_paid_months", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), addMonths(thisMonth(), 2)));
    for (const date of [today(), nextMonth()]) {
      const paid = await ana.post(payUri(plan), { date });
      expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    }
    const before = [await month(ana, monthText(thisMonth())), await month(ana, monthText(nextMonth()))];

    const { status, body: fixa } = await ana.patch(billUri(plan), dropPlan());

    expect(status, JSON.stringify(fixa)).toBe(200);
    expect(fixa.installments).toBeNull();
    expect([await month(ana, monthText(thisMonth())), await month(ana, monthText(nextMonth()))]).toEqual(before);
    expect(before[1]?.[0]?.recurring_bill_id).toBe(plan.id);
    expect(await billIdsIn(ana, nextMonth())).toEqual([[plan.id, true]]);
  });

  it("sol161_only_a_parcelada_drops_its_plan", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const ahead = (months: number) => addMonths(thisMonth(), months);
    const rentCategory = await categoryId(ana, "Aluguel");
    const fixa = await create(ana, rent(rentCategory));
    const paused = await create(ana, rent(rentCategory));
    await ana.patch(billUri(paused), { active: false });
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), ahead(2)));
    const theirs = await create(bia, fies(await categoryId(bia, "Internet"), ahead(2)));
    const bills = await ana.list(`${BILLS}?include_inactive=true`);

    for (const bill of [fixa, paused, card]) {
      expectInvalid(await ana.patch(billUri(bill), dropPlan()), "installments", String(bill.id));
    }
    for (const [body, field] of [
      [{ installments: null }, "last_month"],
      [{ last_month: null }, "last_month"],
      [{ installments: null, last_month: ahead(2) }, "last_month"],
      [{ installments: 6, last_month: null }, "last_month"],
      [{ installments: null, last_month: null, active: true }, "active"],
      [{ installments: null, last_month: null, active: false }, "active"],
    ] as const) {
      expectInvalid(await ana.patch(billUri(plan), body), field, JSON.stringify(body));
    }
    expect((await ana.patch(billUri(theirs), dropPlan())).status).toBe(404);
    expect(await ana.list(`${BILLS}?include_inactive=true`)).toEqual(bills);
    expect(bills.some((bill) => bill.id === paused.id && bill.last_month === thisMonth())).toBe(true);
    expect((await bia.get(BILLS)).body).toEqual([theirs]);
  });

  it("sol161_a_patch_without_plan_keys_keeps_the_plan", async () => {
    const ana = await anotherUser("ana@example.com");
    const last = addMonths(thisMonth(), 2);
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), last));

    const { status, body: renamed } = await ana.patch(billUri(plan), { name: "Fies 2" });

    expect(status, JSON.stringify(renamed)).toBe(200);
    expect(renamed).toMatchObject({ name: "Fies 2", installments: 6, last_month: last });
  });

  it("sol161_a_fixa_paused_this_month_turns_parcelada", async () => {
    const ana = await anotherUser("ana@example.com");
    const uri = billUri(await create(ana, rent(await categoryId(ana, "Aluguel"))));
    await setActiveSince("2026-01-01");
    const paused = await ana.patch(uri, { active: false });
    expect(paused.body.last_month).toBe(thisMonth());

    const last = addMonths(thisMonth(), 2);
    const { status, body: plan } = await ana.patch(uri, { installments: 3, last_month: last });

    expect(status, JSON.stringify(plan)).toBe(200);
    expect(plan).toMatchObject({ active: true, installments: 3, last_month: last });
    expect(await activeSince()).toBe("2026-01-01");
  });

  it("delete_archives_the_bill", async () => {
    const ana = await anotherUser("ana@example.com");
    const uri = billUri(await create(ana, rent(await categoryId(ana, "Aluguel"))));

    expect((await ana.delete(uri)).status).toBe(204);
    expect((await ana.delete(uri)).status).toBe(404);
    expect((await ana.patch(uri, { active: true })).status).toBe(404);
    expect((await ana.get(`${BILLS}?include_inactive=true`)).body).toEqual([]);
  });

  it("another_users_bill_is_not_found", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const uri = billUri(await create(ana, rent(await categoryId(ana, "Aluguel"))));

    expect((await bia.patch(uri, { amount: "1" })).status).toBe(404);
    expect((await bia.delete(uri)).status).toBe(404);
    expect((await bia.delete(`${BILLS}/not-a-uuid`)).status).toBe(400);
    expect((await ana.list(BILLS))[0]?.amount).toBe("2259.56");
  });

  it("rules_2_and_3_paying_creates_a_linked_bill_entry", async () => {
    const [ana, bill] = await openedWithRent();

    const { status, body: paid } = await ana.post(payUri(bill), { date: "2026-11-05" });

    expect(status, JSON.stringify(paid)).toBe(201);
    expect(paid).toMatchObject({ kind: "bill", amount: "2259.56", date: "2026-11-05", recurring_bill_id: bill.id });
    expect((paid.category as Row).name).toBe("Aluguel");
    expect(await month(ana, "2026-11")).toEqual([paid]);

    const december = await ana.post(`${payUri(bill)}?month=2026-12`, { date: "2026-12-04", amount: "2300.00" });
    expect(december.status, JSON.stringify(december.body)).toBe(201);
    expect(december.body.amount).toBe("2300.00");
    expect((await ana.list(BILLS))[0]?.amount).toBe("2259.56");
  });

  it("rule_4_a_bill_is_paid_once_a_month", async () => {
    const [ana, bill] = await openedWithRent();
    await ana.post(payUri(bill), { date: "2026-11-05" });

    const { status, body: problem } = await ana.post(payUri(bill), { date: "2026-11-30" });

    expect(status).toBe(409);
    expect(slug(problem)).toBe("bill-already-paid");
    const december = await ana.post(payUri(bill), { date: "2026-12-01" });
    const moved = await ana.patch(entryUri(december.body), { date: "2026-11-20", bill_month: "2026-11" });
    expect(moved.status).toBe(409);
    expect(slug(moved.body)).toBe("bill-already-paid");
  });

  it("rule_5_unpaying_deletes_the_months_entry", async () => {
    const [ana, bill] = await openedWithRent();
    await ana.post(payUri(bill), { date: "2026-11-05" });
    await ana.post(payUri(bill), { date: "2026-12-05" });
    const unpay = `${payUri(bill)}?month=2026-11`;

    expect((await ana.delete(unpay)).status).toBe(204);

    expect(await month(ana, "2026-11")).toEqual([]);
    expect(await month(ana, "2026-12")).toHaveLength(1);
    expect((await ana.delete(unpay)).status).toBe(404);
    const again = await ana.post(payUri(bill), { date: "2026-11-06" });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });

  it("rule_12_and_the_entry_rules_guard_a_payment", async () => {
    const [ana, bill] = await openedWithRent();
    const november = `${payUri(bill)}?month=2026-11`;

    for (const [uri, body, field] of [
      [november, { date: "2101-01-01" }, "date"],
      [november, { date: "2026-11-05", amount: "0" }, "amount"],
      [november, { date: "2026-11-05", amount: "1.001" }, "amount"],
      [`${payUri(bill)}?month=11-2026`, { date: "2026-11-05" }, "month"],
    ] as const) {
      expectInvalid(await ana.post(uri, body), field, `${uri} ${JSON.stringify(body)}`);
    }
    for (const uri of [payUri(bill), november]) {
      expectRule(await ana.post(uri, { date: "2026-10-31" }), "before-opening-date");
    }
    expectInvalid(await ana.delete(`${payUri(bill)}?month=2026-1`), "month");
    expect((await ana.delete(payUri(bill))).status).toBe(400);
    expect(await month(ana, "2026-11")).toEqual([]);
  });

  it("only_the_owner_pays_an_active_bill", async () => {
    const [ana, bill] = await openedWithRent();
    const bia = await anotherUser("bia@example.com");
    await openAt(bia, "0", "2026-11-01");

    expect((await bia.post(payUri(bill), { date: "2026-11-05" })).status).toBe(404);
    await ana.post(payUri(bill), { date: "2026-11-05" });
    expect((await bia.delete(`${payUri(bill)}?month=2026-11`)).status).toBe(404);
    await ana.delete(billUri(bill));
    expect((await ana.post(payUri(bill), { date: "2026-12-05" })).status).toBe(404);
    expect((await month(ana, "2026-11"))[0]?.recurring_bill_id).toBe(bill.id);
  });

  it("sol152_a_monthly_conta_series_becomes_a_conta_fixa_paid_in_its_months", async () => {
    const ana = await anotherUser("ana@example.com");
    const start = addMonths(thisMonth(), -3);
    await openAt(ana, "5000", start);
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, { date: start, amount: "500", kind: "bill", category_id: light, repeat_months: 24 });
    const gap = addMonths(start, 1);
    const gone = (await month(ana, monthText(gap)))[0] as Row;
    await ana.delete(`${entryUri(gone)}?scope=this`);
    const monthNumbers = async (first: string): Promise<unknown[]> => {
      const view = await monthView(ana, first);
      return [view.totals, view.projected_balance];
    };
    const before: unknown[][] = [];
    for (const months of [0, 1, 2, 3]) before.push(await monthNumbers(addMonths(start, months)));
    const nextBefore = (await monthNumbers(nextMonth()))[1];
    const yearUri = `/api/reports/year?year=${thisMonth().slice(0, 4)}`;
    const spendingUri = `/api/reports/categories?month=${monthText(thisMonth())}`;
    const [year, spending] = [(await ana.get(yearUri)).body, (await ana.get(spendingUri)).body];
    const lastMonth = addMonths(start, 23);

    const { status, body: bill } = await ana.post(fromEntry(first), {
      name: "Porto",
      amount: "500",
      due_day: 1,
      category_id: light,
      installments: 24,
      last_month: lastMonth,
    });

    expect(status, JSON.stringify(bill)).toBe(201);
    expect(await ana.list(BILLS)).toHaveLength(1);
    for (const months of [0, 1, 2, 3]) {
      const first = addMonths(start, months);
      const rows = await month(ana, monthText(first));
      if (first === gap) {
        expect(rows).toEqual([]);
        const [row] = rowsOf(await monthView(ana, gap));
        expect([row?.paid, row?.overdue, row?.lands_on]).toEqual([false, false, null]);
      } else {
        expect(rows, first).toHaveLength(1);
        expect(rows[0]).toMatchObject({ recurring_bill_id: bill.id, series: null, amount: "500.00", date: first });
        expect((rows[0]?.category as Row | undefined)?.id).toBe(light);
      }
      expect(await monthNumbers(first), first).toEqual(before[months]);
    }
    expect((await monthNumbers(nextMonth()))[1]).toBe(nextBefore);
    expect((await ana.get(yearUri)).body).toEqual(year);
    expect((await ana.get(spendingUri)).body).toEqual(spending);
    await ana.get("/api/forecast");
    expect(await month(ana, monthText(nextMonth()))).toEqual([]);
    expect(await month(ana, monthText(lastMonth))).toEqual([]);
  });

  it("sol152_todays_member_becomes_the_payment_and_later_ones_leave", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", thisMonth());
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, {
      date: today(),
      amount: "300",
      kind: "bill",
      category_id: light,
      repeat_months: 3,
    });
    const body = { name: "Psicóloga", amount: "300", due_day: Number(today().slice(8, 10)), category_id: light };

    const { status, body: bill } = await ana.post(fromEntry(first), body);

    expect(status, JSON.stringify(bill)).toBe(201);
    const rows = await month(ana, monthText(thisMonth()));
    expect([rows.length, rows[0]?.recurring_bill_id]).toEqual([1, bill.id]);
    for (const ahead of [1, 2]) expect(await month(ana, monthText(addMonths(thisMonth(), ahead)))).toEqual([]);
    expect(rowsOf(await monthView(ana, thisMonth()))[0]?.paid).toBe(true);
  });

  const convertedLuz = async (ana: Session, repeats: Row, deleted: number): Promise<Row> => {
    await openAt(ana, "0", thisMonth());
    const light = await categoryId(ana, "Luz");
    const market = await categoryId(ana, "Mercado");
    const body = { date: thisMonth(), amount: "300", kind: "daily", category_id: market, ...repeats };
    const first = await entry(ana, body);
    const saida = await ana.patch(`${entryUri(first)}?scope=all`, { kind: "bill", category_id: light });
    expect(saida.status, JSON.stringify(saida.body)).toBe(200);
    const [gone] = await month(ana, monthText(addMonths(thisMonth(), deleted)));
    expect((await ana.delete(entryUri(gone as Row))).status).toBe(204);
    const { status, body: bill } = await ana.post(fromEntry(first), { ...rent(light), due_day: 1 });
    expect(status, JSON.stringify(bill)).toBe(201);
    return bill;
  };

  it.each([
    ["between_members", { repeat_months: 6 }, 2],
    ["last_at_the_60_month_cap", { open_ended: true }, 59],
  ])("sol299_a_deleted_month_%s_is_skipped_once_the_series_is_a_conta_fixa", async (_where, repeats, deleted) => {
    const ana = await anotherUser("ana@example.com");
    const gap = addMonths(thisMonth(), deleted);

    const bill = await convertedLuz(ana, repeats, deleted);

    expect(await monthRows(bill)).toEqual([[gap, null, true]]);
    expect(rowsOf(await monthView(ana, gap))[0]?.skipped).toBe(true);
    expect(rowsOf(await monthView(ana, addMonths(gap, -1)))[0]?.skipped).toBe(false);
  });

  it("sol299_months_after_a_series_ended_stay_owed_once_it_is_a_conta_fixa", async () => {
    const ana = await anotherUser("ana@example.com");

    const bill = await convertedLuz(ana, { repeat_months: 3 }, 2);

    expect(await monthRows(bill)).toEqual([]);
  });

  it.each([
    ["this_month", 1],
    ["a_later_month", 4],
  ])("sol299_a_payment_of_%s_moved_to_the_month_after_it_stays_owed", async (_when, position) => {
    const ana = await anotherUser("ana@example.com");
    const start = previousMonth();
    await openAt(ana, "5000", start);
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, { date: start, amount: "300", kind: "bill", category_id: light, repeat_months: 12 });
    const from = addMonths(start, position);
    const [payment] = await month(ana, monthText(from));
    const moved = await ana.patch(`${entryUri(payment as Row)}?scope=this`, { date: addDays(addMonths(from, 1), 1) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    const { status, body: bill } = await ana.post(fromEntry(first), {
      ...rent(light),
      due_day: Number(today().slice(8, 10)),
    });

    expect(status, JSON.stringify(bill)).toBe(201);
    expect(await monthRows(bill)).toEqual([]);
    expect(rowsOf(await monthView(ana, from))[0]).toMatchObject({ paid: false, skipped: false });
  });

  it("sol299_a_payment_moved_past_the_last_month_of_the_conta_stays_owed", async () => {
    const ana = await anotherUser("ana@example.com");
    const start = previousMonth();
    await openAt(ana, "5000", start);
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, { date: start, amount: "300", kind: "bill", category_id: light, repeat_months: 6 });
    const from = addMonths(start, 4);
    const [payment] = await month(ana, monthText(from));
    const moved = await ana.patch(`${entryUri(payment as Row)}?scope=this`, { date: addMonths(start, 6) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    const conta = { ...rent(light), due_day: 1, installments: 5, last_month: addMonths(start, 5) };
    const { status, body: bill } = await ana.post(fromEntry(first), conta);

    expect(status, JSON.stringify(bill)).toBe(201);
    expect(rowsOf(await monthView(ana, from))[0]).toMatchObject({ paid: false, skipped: false });
  });

  it("sol299_months_after_a_deleted_cards_subscription_stay_owed_once_it_is_a_conta_fixa", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "5000", thisMonth());
    const card = await create(ana, uncategorizedCard());
    const market = await categoryId(ana, "Mercado");
    const body = {
      date: today(),
      amount: "30",
      kind: "daily",
      category_id: market,
      card_id: card.id,
      open_ended: true,
    };
    const subscription = await entry(ana, body);
    const [last] = await month(ana, monthText(addMonths(thisMonth(), 59)));
    expect((await ana.delete(entryUri(last as Row))).status).toBe(204);
    expect((await ana.delete(billUri(card))).status).toBe(204);
    const light = await categoryId(ana, "Luz");
    const saida = await ana.patch(`${entryUri(subscription)}?scope=all`, {
      card_id: null,
      kind: "bill",
      category_id: light,
    });
    expect(saida.status, JSON.stringify(saida.body)).toBe(200);

    const { status, body: bill } = await ana.post(fromEntry(subscription), rent(light));

    expect(status, JSON.stringify(bill)).toBe(201);
    expect(await monthRows(bill)).toEqual([]);
  });

  it("sol152_a_series_a_bill_cannot_hold_is_refused_and_nothing_changes", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const start = twoMonthsBack();
    await openAt(ana, "0", start);
    await openAt(bia, "0", start);
    const light = await categoryId(ana, "Luz");
    const conta = (extra: Row): Row => ({ date: start, amount: "100", kind: "bill", category_id: light, ...extra });
    const shared = await entry(ana, conta({ repeat_months: 6 }));
    const second = (await month(ana, monthText(addMonths(start, 1))))[0] as Row;
    expect((await ana.patch(`${entryUri(second)}?scope=this`, { date: addDays(start, 14) })).status).toBe(200);
    const weekly = await entry(ana, conta({ repeat_months: 3, repeat_every: "week" }));
    const yearly = await entry(ana, conta({ repeat_months: 2, repeat_every: "year" }));
    const paidBill = await create(ana, { name: "Água", amount: "80", due_day: 1, category_id: light });
    const payment = (await ana.post(payUri(paidBill), { date: thisMonth() })).body;
    const theirs = await entry(bia, {
      date: start,
      amount: "100",
      kind: "bill",
      category_id: await categoryId(bia, "Luz"),
      repeat_months: 2,
    });
    const members = () => scalar(sql`SELECT count(*)::int AS value FROM transactions WHERE series_id IS NOT NULL`);
    const held = await members();
    const body = { name: "Luz", amount: "100", due_day: 1, category_id: light };

    for (const [refused, rule] of [
      [shared, "series-shared-month"],
      [weekly, "cannot-become-bill"],
      [yearly, "cannot-become-bill"],
      [payment, "cannot-become-bill"],
    ] as const) {
      expectRule(await ana.post(fromEntry(refused), body), rule);
    }
    expect((await ana.post(fromEntry(theirs), body)).status).toBe(404);
    expect(await ana.list(BILLS)).toHaveLength(1);
    expect(await members()).toBe(held);
  });

  it("sol152_a_series_holding_another_kind_is_refused_and_nothing_changes", async () => {
    const ana = await anotherUser("ana@example.com");
    const start = previousMonth();
    await openAt(ana, "0", start);
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, { date: start, amount: "100", kind: "bill", category_id: light, repeat_months: 3 });
    const other = (await month(ana, monthText(thisMonth())))[0] as Row;
    await db().execute(sql`UPDATE transactions SET kind = 'daily' WHERE id = ${String(other.id)}::uuid`);

    expectRule(
      await ana.post(fromEntry(first), { name: "Luz", amount: "100", due_day: 1, category_id: light }),
      "cannot-become-bill",
    );
    expect(await ana.list(BILLS)).toEqual([]);
    const seriesId = String((first.series as Row).id);
    expect(
      await scalar(sql`SELECT count(*)::int AS value FROM transactions
        WHERE series_id = ${seriesId}::uuid AND recurring_bill_id IS NULL`),
    ).toBe(3);
  });

  it("sol152_two_concurrent_conversions_of_one_series_make_one_bill", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", thisMonth());
    const light = await categoryId(ana, "Luz");
    const first = await entry(ana, {
      date: thisMonth(),
      amount: "100",
      kind: "bill",
      category_id: light,
      repeat_months: 3,
    });
    const body = { name: "Luz", amount: "100", due_day: 1, category_id: light };
    const lock = await holdSeries(first);

    const results = await behind(
      lock,
      2,
      Promise.all([ana.post(fromEntry(first), body), ana.post(fromEntry(first), body)]),
    );

    const statuses = results.map((result) => result.status).sort();
    expect(statuses, JSON.stringify(results)).toEqual([201, 422]);
    expect(slug(results.find((result) => result.status === 422)?.body ?? {})).toBe("cannot-become-bill");
    expect(await ana.list(BILLS)).toHaveLength(1);
  });

  it("r8_a_saida_entry_becomes_a_bill_and_its_payment", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-11-01");
    const housing = await categoryId(ana, "Aluguel");
    const light = await categoryId(ana, "Luz");
    const saida = await entry(ana, { date: "2026-11-07", amount: "2259.56", kind: "bill", category_id: housing });
    const body = { name: "Aluguel", amount: "2259.56", due_day: 7, category_id: light };

    const { status, body: bill } = await ana.post(fromEntry(saida), body);

    expect(status, JSON.stringify(bill)).toBe(201);
    expect(bill).toMatchObject({ due_day: 7, amount: "2259.56" });
    const listed = await month(ana, "2026-11");
    expect(listed[0]).toMatchObject({ recurring_bill_id: bill.id, amount: "2259.56" });
    expect((listed[0]?.category as Row | undefined)?.id).toBe(light);
    expectRule(await ana.post(fromEntry(saida), body), "cannot-become-bill");
    expect(await ana.list(BILLS)).toHaveLength(1);
  });

  it("r8_only_the_callers_standalone_saida_becomes_a_bill", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    await openAt(ana, "0", "2026-11-01");
    await openAt(bia, "0", "2026-11-01");
    const housing = await categoryId(ana, "Aluguel");
    const market = await categoryId(ana, "Mercado");
    const economia = await categoryId(ana, "Economia");
    const daily = await entry(ana, { date: "2026-11-07", amount: "10", kind: "daily", category_id: market });
    const member = await entry(ana, {
      date: "2026-11-07",
      amount: "10",
      kind: "bill",
      category_id: housing,
      repeat_months: 2,
      repeat_every: "week",
    });
    await entry(ana, { date: "2026-11-01", amount: "100", kind: "bill", category_id: economia });
    const resgate = { id: await withdraw(ana, economia, "2026-11-02", "50") };
    const theirs = await entry(bia, {
      date: "2026-11-07",
      amount: "10",
      kind: "bill",
      category_id: await categoryId(bia, "Aluguel"),
    });
    const body = { name: "Aluguel", amount: "10", due_day: 7, category_id: housing };

    for (const refused of [daily, member, resgate]) {
      expectRule(await ana.post(fromEntry(refused), body), "cannot-become-bill");
    }
    for (const missing of [theirs, { id: NIL }]) {
      expect((await ana.post(fromEntry(missing), body)).status).toBe(404);
    }
    expect((await ana.post(`${BILLS}?transaction_id=nope`, body)).status).toBe(400);
    expect((await ana.get(BILLS)).body).toEqual([]);
    expect((await month(ana, "2026-11"))[0]?.recurring_bill_id).toBeNull();
  });

  it("a_bill_keeps_its_archived_category_until_another_is_picked", async () => {
    const ana = await anotherUser("ana@example.com");
    const rentCategory = await categoryId(ana, "Aluguel");
    const light = await categoryId(ana, "Luz");
    const uri = billUri(await create(ana, rent(rentCategory)));
    await db().execute(
      sql`UPDATE categories SET archived_at = now() WHERE id IN (${rentCategory}::uuid, ${light}::uuid)`,
    );

    const { status, body: kept } = await ana.patch(uri, { name: "Aluguel novo", category_id: rentCategory });
    expect(status, JSON.stringify(kept)).toBe(200);
    expect(kept).toMatchObject({ category_id: rentCategory, name: "Aluguel novo" });

    expect((await ana.patch(uri, { category_id: light })).status).toBe(422);
  });

  it("a_bill_on_a_category_no_longer_bill_is_neither_paid_nor_resumed", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const rentCategory = await categoryId(ana, "Aluguel");
    const bill = await create(ana, rent(rentCategory));
    await db().execute(sql`UPDATE categories SET kind = 'daily', color = 'cat-24' WHERE id = ${rentCategory}::uuid`);

    expect((await ana.post(payUri(bill), { date: "2026-11-05" })).status).toBe(422);
    expect((await ana.patch(billUri(bill), { active: false })).status).toBe(200);
    expect((await ana.patch(billUri(bill), { active: true })).status).toBe(422);
    expect(await month(ana, "2026-11")).toEqual([]);
  });

  it("d28_a_card_is_a_bill_with_a_closing_day_and_no_amount", async () => {
    const ana = await anotherUser("ana@example.com");
    const light = await categoryId(ana, "Luz");

    const card = await create(ana, porto(await categoryId(ana, "Cartão")));

    expect(card).toMatchObject({ amount: null, closing_day: 3 });
    expect((await ana.get(BILLS)).body).toEqual([card]);
    const conta = await create(ana, { name: "Luz", amount: "100", due_day: 5, category_id: light });
    expect(conta.closing_day).toBeNull();
    for (const [bill, body, field] of [
      [card, { active: false }, "active"],
      [card, { amount: "10" }, "amount"],
      [card, { closing_day: 0 }, "closing_day"],
      [conta, { closing_day: 3 }, "closing_day"],
    ] as const) {
      expectInvalid(await ana.patch(billUri(bill), body), field, JSON.stringify(body));
    }
    const moved = await ana.patch(billUri(card), { closing_day: 28 });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.closing_day).toBe(28);
  });

  it("sol305_a_subscription_written_while_its_card_is_deleted_never_stays_on_it", async () => {
    const ana = await anotherUser("ana@example.com");
    const card = await create(ana, uncategorizedCard());
    const category = await categoryId(ana, "Mercado");
    const subscription = { date: today(), amount: "30", kind: "daily", category_id: category, open_ended: true };
    const { body: plain } = await ana.post("/api/transactions", subscription);
    const lock = await holdSettings(await userId(ana));

    const deleting = ana.delete(billUri(card));
    const writing = [
      ana.post("/api/transactions", { ...subscription, card_id: card.id }),
      ana.patch(`/api/transactions/${String(plain.id)}?scope=following`, { card_id: card.id }),
    ];
    const [deleted] = await behind(lock, 3, Promise.all([deleting, ...writing]));

    expect(deleted?.status).toBe(204);
    const { rows } = await db().execute<{ open: number }>(sql`
      SELECT count(*)::int AS open FROM transactions
      WHERE card_id = ${String(card.id)}::uuid AND (series_open OR date > ${today()}::date)`);
    expect(rows).toEqual([{ open: 0 }]);
  });

  it("sol297_a_limit_cleared_while_the_name_changes_stays_cleared", async () => {
    const ana = await anotherUser("ana@example.com");
    const card = await create(ana, { ...uncategorizedCard(), credit_limit: "5000" });
    const [id, cardId] = [await userId(ana), String(card.id)];
    const lock = await holdSettings(id);

    await behind(
      lock,
      4,
      Promise.all([
        updateBill(db(), id, cardId, { credit_limit: null }),
        updateBill(db(), id, cardId, { name: "Porto" }),
        updateBill(db(), id, cardId, { name: "Porto" }),
        updateBill(db(), id, cardId, { name: "Porto" }),
      ]),
    );

    const [saved] = await ana.list(BILLS);
    expect([saved?.name, saved?.credit_limit]).toEqual(["Porto", null]);
  });

  it("sol297_a_card_takes_an_optional_limit_that_only_null_clears", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const without = await create(ana, uncategorizedCard());
    const card = await create(ana, { ...uncategorizedCard(), credit_limit: "5000" });
    expect([without.credit_limit, card.credit_limit]).toEqual([null, "5000.00"]);

    for (const [body, kept] of [
      [{ name: "Nubank" }, "5000.00"],
      [{ credit_limit: "0.01" }, "0.01"],
      [{ credit_limit: "9999999999.99", closing_day: 4 }, "9999999999.99"],
      [{ credit_limit: null }, null],
      [{ due_day: 12 }, null],
      [{ credit_limit: "800.5" }, "800.50"],
    ] as const) {
      const { status, body: changed } = await ana.patch(billUri(card), body);
      expect([status, changed.credit_limit], JSON.stringify(body)).toEqual([200, kept]);
    }
    expect((await bia.patch(billUri(card), { credit_limit: "1" })).status).toBe(404);
    expect((await ana.list(BILLS)).map((bill) => bill.credit_limit).sort()).toEqual(["800.50", null]);
  });

  it("sol297_a_limit_out_of_range_or_on_a_conta_fixa_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");
    const housing = await categoryId(ana, "Aluguel");
    const card = await create(ana, { ...uncategorizedCard(), credit_limit: "5000" });
    const conta = await create(ana, rent(housing));

    for (const limit of ["0", "-1", "10.001", "10000000000"]) {
      expectInvalid(await ana.post(BILLS, { ...uncategorizedCard(), credit_limit: limit }), "credit_limit", limit);
      expectInvalid(await ana.patch(billUri(card), { credit_limit: limit }), "credit_limit", limit);
    }
    expectInvalid(await ana.post(BILLS, { ...rent(housing), credit_limit: "100" }), "credit_limit");
    expectInvalid(await ana.patch(billUri(conta), { credit_limit: "100" }), "credit_limit");
    expect((await ana.patch(billUri(conta), { credit_limit: null })).status).toBe(200);
    expect(await ana.list(BILLS)).toHaveLength(2);
    expect((await ana.list(BILLS)).find((bill) => bill.id === card.id)).toEqual(card);
  });

  it("sol310_a_card_takes_an_optional_network_that_only_null_clears", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const card = await create(ana, uncategorizedCard());
    expect(card.network).toBeNull();
    for (const network of ["visa", "mastercard", "elo", "amex", "hipercard"]) {
      const created = await create(ana, { ...uncategorizedCard(), network });
      expect((await ana.list(BILLS)).find((bill) => bill.id === created.id)?.network).toBe(network);
    }

    for (const [body, kept] of [
      [{ network: "visa" }, "visa"],
      [{ name: "Nubank" }, "visa"],
      [{ network: "elo", closing_day: 4 }, "elo"],
      [{ network: null }, null],
      [{ due_day: 12 }, null],
      [{ network: "amex" }, "amex"],
    ] as const) {
      const { status, body: changed } = await ana.patch(billUri(card), body);
      expect([status, changed.network], JSON.stringify(body)).toEqual([200, kept]);
    }
    expect((await bia.patch(billUri(card), { network: "visa" })).status).toBe(404);
    expect((await ana.list(BILLS)).find((bill) => bill.id === card.id)?.network).toBe("amex");
  });

  it("sol310_an_unknown_network_or_one_on_a_conta_fixa_is_refused", async () => {
    const ana = await anotherUser("ana@example.com");
    const housing = await categoryId(ana, "Aluguel");
    const card = await create(ana, { ...uncategorizedCard(), network: "visa" });
    const conta = await create(ana, rent(housing));

    for (const network of ["diners", "Visa", ""]) {
      expectInvalid(await ana.post(BILLS, { ...uncategorizedCard(), network }), "network", network);
      expectInvalid(await ana.patch(billUri(card), { network }), "network", network);
    }
    expectInvalid(await ana.post(BILLS, { ...rent(housing), network: "visa" }), "network");
    expectInvalid(await ana.patch(billUri(conta), { network: "visa" }), "network");
    expect((await ana.patch(billUri(conta), { network: null })).status).toBe(200);
    expect(await ana.list(BILLS)).toHaveLength(2);
    expect((await ana.list(BILLS)).find((bill) => bill.id === card.id)).toEqual(card);
  });

  it("d28_a_card_is_paid_with_an_amount_even_once_archived", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));

    expectInvalid(await ana.post(payUri(card), { date: "2026-11-10" }), "amount");
    const { status, body: paid } = await ana.post(payUri(card), { date: "2026-11-10", amount: "52.00" });
    expect(status, JSON.stringify(paid)).toBe(201);
    expect(paid).toMatchObject({ kind: "bill", amount: "52.00", card_id: null });

    expect((await ana.delete(billUri(card))).status).toBe(204);
    const december = await ana.post(payUri(card), { date: "2026-12-10", amount: "30.00" });
    expect(december.status, JSON.stringify(december.body)).toBe(201);
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("d28_an_entry_never_becomes_a_card", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-11-01");
    const saida = await entry(ana, {
      date: "2026-11-07",
      amount: "50",
      kind: "bill",
      category_id: await categoryId(ana, "Aluguel"),
    });

    expectInvalid(await ana.post(fromEntry(saida), porto(await categoryId(ana, "Cartão"))), "transaction_id");
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("d28_a_card_never_pays_into_economia", async () => {
    const ana = await anotherUser("ana@example.com");
    const economia = await categoryId(ana, "Economia");

    expectInvalid(await ana.post(BILLS, porto(economia)), "category_id");
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    expectInvalid(await ana.patch(billUri(card), { category_id: economia }), "category_id");
    const saving = await create(ana, { name: "Reserva", amount: "100", due_day: 5, category_id: economia });
    expect(saving.category_id).toBe(economia);
  });

  it("sol113_a_payment_keeps_its_kind_and_takes_only_a_bill_category", async () => {
    const [ana, rentBill] = await openedWithRent();
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    const conta = (await ana.post(payUri(rentBill), { date: "2026-11-05" })).body;
    const fatura = (await ana.post(payUri(card), { date: "2026-11-10", amount: "52.00" })).body;
    const mercado = await categoryId(ana, "Mercado");
    const salario = await categoryId(ana, "Salário");
    const luz = await categoryId(ana, "Luz");
    const bia = await anotherUser("bia@example.com");

    for (const paid of [conta, fatura]) {
      for (const [body, field] of [
        [{ kind: "daily", category_id: mercado }, "kind"],
        [{ kind: "daily" }, "kind"],
        [{ kind: "income", category_id: salario }, "kind"],
        [{ category_id: mercado }, "category_id"],
      ] as const) {
        expectInvalid(await ana.patch(entryUri(paid), body), field, JSON.stringify(body));
      }
      const refused = await ana.patch(entryUri(paid), { kind: "daily", category_id: mercado });
      expect(refused.status).toBe(422);
      expect((refused.body.errors as Row[])[0]?.message).toBe("a conta fixa payment stays a Saída");
      expect(await month(ana, "2026-11")).toContainEqual(paid);
      expect((await bia.patch(entryUri(paid), { kind: "daily" })).status).toBe(404);
      const { status, body: changed } = await ana.patch(entryUri(paid), {
        kind: "bill",
        amount: "60",
        note: "pago",
        category_id: luz,
      });
      expect(status, JSON.stringify(changed)).toBe(200);
      expect(changed).toMatchObject({
        kind: "bill",
        amount: "60.00",
        note: "pago",
        recurring_bill_id: paid.recurring_bill_id,
      });
    }
    const plain = await entry(ana, { date: "2026-11-07", amount: "50", kind: "bill", category_id: luz });
    const moved = await ana.patch(entryUri(plain), { kind: "daily", category_id: mercado });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.kind).toBe("daily");
    expect((await ana.delete(entryUri(conta))).status).toBe(204);
  });

  it("sol295_all_moves_a_full_payment_through_an_earlier_member", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    const first = await entry(ana, {
      date: "2026-11-02",
      amount: "50",
      kind: "daily",
      repeat_months: 3,
      category_id: await categoryId(ana, "Mercado"),
      card_id: card.id,
    });
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "50" });
    const second = entryUri((await month(ana, "2026-12"))[0] as Row);
    const spent = async () => (await month(ana, "2026-11")).find((row) => row.id === first.id);

    expect((await ana.patch(`${second}?scope=all`, { note: "feira" })).status).toBe(200);
    expect((await ana.patch(`${second}?scope=following`, { amount: "70" })).status).toBe(200);
    expect(await spent()).toMatchObject({ amount: "50.00", note: "feira" });
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "50.00"]]);

    expect((await ana.patch(`${second}?scope=all`, { amount: "60" })).status).toBe(200);
    expect((await spent())?.amount).toBe("60.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "60.00"]]);

    expect((await ana.delete(`${second}?scope=all`)).status).toBe(204);
    expect(await spent()).toBeUndefined();
    expect(await paymentsOf(card)).toEqual([]);
  });

  it("d33_a_yearly_series_member_never_becomes_a_bill_payment", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "0", "2026-11-01");
    const housing = await categoryId(ana, "Aluguel");
    await entry(ana, {
      date: "2026-11-07",
      amount: "10",
      kind: "bill",
      category_id: housing,
      repeat_months: 3,
      repeat_every: "year",
    });
    const later = (await month(ana, "2027-11"))[0] as Row;

    expectRule(
      await ana.post(fromEntry(later), { name: "Aluguel", amount: "10", due_day: 7, category_id: housing }),
      "cannot-become-bill",
    );
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("sol295_each_reached_member_moves_the_payment_of_its_own_card", async () => {
    const ana = await openedOn(NOVEMBER);
    const cards = await categoryId(ana, "Cartão");
    const card = await create(ana, porto(cards));
    const other = await create(ana, { name: "Nubank", due_day: 10, closing_day: 3, category_id: cards });
    await entry(ana, {
      date: "2026-11-02",
      amount: "50",
      kind: "daily",
      repeat_months: 6,
      category_id: await categoryId(ana, "Mercado"),
      card_id: card.id,
    });
    const first = await seriesMember(ana, "2026-11");
    expect((await ana.patch(`${entryUri(first)}?scope=this`, { card_id: other.id })).status).toBe(200);
    await paidMonth(ana, other, NOVEMBER, { date: "2026-11-10", amount: "50" });
    await paidMonth(ana, card, DECEMBER, { date: "2026-12-10", amount: "50" });
    const second = entryUri(await seriesMember(ana, "2026-12"));

    expect((await ana.patch(`${second}?scope=all`, { note: "feira" })).status).toBe(200);
    expect(await seriesMember(ana, "2026-11")).toMatchObject({ card_id: other.id, note: "feira" });
    expect((await seriesMember(ana, "2026-12")).card_id).toBe(card.id);

    expect((await ana.patch(`${second}?scope=all`, { amount: "60" })).status).toBe(200);
    expect(await paymentsOf(other)).toEqual([["2026-11-10", "60.00"]]);
    expect(await paymentsOf(card)).toEqual([["2026-12-10", "60.00"]]);

    expect((await ana.patch(`${second}?scope=all`, { card_id: null })).status).toBe(200);
    expect(await paymentsOf(other)).toEqual([]);
    expect(await paymentsOf(card)).toEqual([]);
  });

  it("sol295_a_move_into_a_paid_fatura_raises_it_and_all_takes_a_new_card", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    const mercado = await categoryId(ana, "Mercado");
    await entry(ana, { date: "2026-11-02", amount: "50", kind: "daily", category_id: mercado, card_id: card.id });
    await entry(ana, { date: "2026-11-05", amount: "10", kind: "daily", repeat_months: 3, category_id: mercado });
    const second = entryUri(await seriesMember(ana, "2026-12"));
    const carded = await ana.patch(`${second}?scope=all`, { card_id: card.id });
    expect(carded.status, JSON.stringify(carded.body)).toBe(200);
    for (const of of ["2026-11", "2026-12", "2027-01"]) {
      expect((await seriesMember(ana, of)).card_id, of).toBe(card.id);
    }
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "50" });

    expect((await ana.patch(`${second}?scope=all`, { date: "2026-12-02" })).status).toBe(200);

    expect((await seriesMember(ana, "2026-11")).date).toBe("2026-11-02");
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "60.00"]]);
  });

  it("sol140_a_card_without_a_category_lands_in_the_card_group", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const theirs = await cardGroups(bia);
    const group = await categoryId(ana, "Cartão");
    const assinaturas = await categoryId(ana, "Assinaturas");
    const old = await create(ana, { name: "Nubank", due_day: 5, closing_day: 1, category_id: assinaturas });
    const before = (await ana.list("/api/categories")).length;

    const card = await create(ana, uncategorizedCard());

    expect(card).toMatchObject({ category_id: group, closing_day: 3 });
    expect(await ana.list("/api/categories")).toHaveLength(before);
    expect((await ana.list(BILLS)).find((bill) => bill.id === old.id)?.category_id).toBe(assinaturas);
    expect(await cardGroups(bia)).toEqual(theirs);
  });

  it("sol140_with_the_card_group_archived_a_new_cartao_takes_the_lowest_free_fixa_color", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const theirs = await cardGroups(bia);
    const old = await categoryId(ana, "Cartão");
    await archiveCardGroup(ana);

    const card = await create(ana, uncategorizedCard());

    const groups = await cardGroups(ana);
    expect(groups).toHaveLength(1);
    const [id, name, icon, color] = groups[0] ?? [];
    expect(card.category_id).toBe(id);
    expect(id).not.toBe(old);
    expect([name, icon, color]).toEqual(["Cartão", "credit-card", "cat-1"]);
    expect(await cardGroups(bia)).toEqual(theirs);
  });

  it("sol140_an_active_fixa_cartao_not_flagged_is_taken_over", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const theirs = await cardGroups(bia);
    await archiveCardGroup(ana);
    const mine = await ana.post("/api/categories", { name: "cartão", kind: "bill" });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    expect(mine.body.is_card_group).toBe(false);
    const before = (await ana.list("/api/categories")).length;

    const card = await create(ana, uncategorizedCard());

    expect(card.category_id).toBe(mine.body.id);
    const groups = await cardGroups(ana);
    expect([groups.length, groups[0]?.[0], groups[0]?.[1]]).toEqual([1, mine.body.id, "cartão"]);
    expect(await ana.list("/api/categories")).toHaveLength(before);
    expect(await cardGroups(bia)).toEqual(theirs);
  });

  it("sol140_concurrent_first_cards_share_one_card_group", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const theirs = await cardGroups(bia);
    await archiveCardGroup(ana);

    const [first, second] = await Promise.all([
      ana.post(BILLS, uncategorizedCard()),
      ana.post(BILLS, { name: "Nubank", due_day: 5, closing_day: 1 }),
    ]);

    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(first.body.category_id).toBe(second.body.category_id);
    const groups = await cardGroups(ana);
    expect(groups).toHaveLength(1);
    expect(first.body.category_id).toBe(groups[0]?.[0]);
    expect(await cardGroups(bia)).toEqual(theirs);
  });

  it("sol140_a_conta_fixa_still_needs_a_category", async () => {
    const ana = await anotherUser("ana@example.com");

    expectInvalid(await ana.post(BILLS, { name: "Luz", due_day: 10, amount: "100.00" }), "category_id");
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("sol140_the_card_group_is_never_a_subcategory_or_cofrinho_named_cartao", async () => {
    const ana = await anotherUser("ana@example.com");
    await archiveCardGroup(ana);
    for (const parent of ["Casa", "Economia"]) {
      const sub = await ana.post("/api/categories", {
        name: "Cartão",
        kind: "bill",
        parent_id: await categoryId(ana, parent),
      });
      expect(sub.status, JSON.stringify(sub.body)).toBe(201);

      expectInvalid(await ana.post(BILLS, uncategorizedCard()), "category_id", parent);
      expect(await cardGroups(ana)).toEqual([]);
      expect((await ana.get(BILLS)).body).toEqual([]);
      await ana.delete(`/api/categories/${String(sub.body.id)}`);
    }
  });

  it("sol140_a_card_never_lands_in_a_card_group_under_economia", async () => {
    const ana = await anotherUser("ana@example.com");
    const group = await categoryId(ana, "Cartão");
    const economia = await categoryId(ana, "Economia");
    await db().execute(sql`UPDATE categories SET parent_id = ${economia}::uuid WHERE id = ${group}::uuid`);

    expectInvalid(await ana.post(BILLS, uncategorizedCard()), "category_id");
    expect((await ana.get(BILLS)).body).toEqual([]);
  });

  it("sol140_a_full_fixa_palette_still_takes_over_an_active_cartao", async () => {
    const ana = await anotherUser("ana@example.com");
    await archiveCardGroup(ana);
    const mine = await ana.post("/api/categories", { name: "Cartão", kind: "bill" });
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    for (let index = 0; index < 24; index += 1) {
      await ana.post("/api/categories", { name: `Fixa ${index}`, kind: "bill" });
    }
    expect(slug((await ana.post("/api/categories", { name: "Mais", kind: "bill" })).body)).toBe("palette-full");

    const card = await create(ana, uncategorizedCard());

    expect(card.category_id).toBe(mine.body.id);
  });

  it("sol140_inserting_onboarding_bills_without_a_category_is_a_bug", async () => {
    const ana = await anotherUser("ana@example.com");
    const light = await categoryId(ana, "Luz");
    const bill = (category: string | null) => ({
      name: "Luz",
      amount: null,
      due_day: 10,
      category_id: category,
      closing_day: null,
      installments: null,
      last_month: null,
      variable: false,
    });

    await expect(insertAll(db(), await userId(ana), [bill(null), bill(light)])).rejects.toThrow(
      "a conta fixa always has a category",
    );
  });
});

describe("bills auto-pay (D55)", () => {
  it("d55_a_fixed_conta_due_after_the_watermark_is_paid_on_its_due_date", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);

    await autoPayOn(ana, today());
    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual(paidOn([previousMonth(), thisMonth()], "1500.00"));
    const row = await rowDue(ana, thisMonth(), thisMonth());
    expect(row.paid, JSON.stringify(row)).toBe(true);
    expect(typeof row.transaction_id).toBe("string");
    expect(await autoPaidThrough(bill)).toBe(today());
  });

  it("sol295_months_before_the_watermark_read_skipped", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await setAutoPaidThrough(addDays(today(), -1));

    await autoPayOn(ana, today());

    expect((await paymentsOf(bill)).filter(([date]) => date < thisMonth())).toEqual([]);
    expect(await autoPaidThrough(bill)).toBe(today());
    expect(await rowDue(ana, thisMonth(), previousMonth()), "never carried into this month").toEqual({});
    const own = await rowDue(ana, previousMonth(), previousMonth());
    expect([own.paid, own.overdue, own.skipped], JSON.stringify(own)).toEqual([false, false, true]);
  });

  it("sol295_a_variable_conta_pays_itself_and_an_empty_fatura_does_not", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", twoMonthsBack());
    const light = await create(ana, {
      name: "Luz",
      amount: "200",
      due_day: 1,
      variable: true,
      category_id: await categoryId(ana, "Luz"),
    });
    const card = await create(ana, uncategorizedCard());
    await owingSince(twoMonthsBack());

    await autoPayOn(ana, today());

    expect(await paymentsOf(light)).toEqual(paidOn([twoMonthsBack(), previousMonth(), thisMonth()], "200.00"));
    expect(await paymentsOf(card)).toEqual([]);
    expect(await autoPaidThrough(light)).toBe(today());
    expect(await autoPaidThrough(card)).toBe(today());
  });

  it("sol295_nao_paguei_skips_a_due_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await autoPayOn(ana, today());

    expect((await ana.delete(`${payUri(bill)}?month=${monthText(previousMonth())}`)).status).toBe(204);
    await autoPayOn(ana, today());
    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual(paidOn([thisMonth()], "1500.00"));
    expect(await rowDue(ana, thisMonth(), previousMonth()), "never carried into this month").toEqual({});
    const own = await rowDue(ana, previousMonth(), previousMonth());
    expect([own.paid, own.overdue, own.skipped], JSON.stringify(own)).toEqual([false, false, true]);
  });

  it("sol294_excluir_of_an_auto_payment_skips_its_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await autoPayOn(ana, today());
    const paid = (await month(ana, monthText(previousMonth()))).find((row) => row.recurring_bill_id === bill.id);

    expect((await ana.delete(entryUri(paid ?? {}))).status).toBe(204);
    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual(paidOn([thisMonth()], "1500.00"));
    expect(await rowDue(ana, thisMonth(), previousMonth()), "never carried into this month").toEqual({});
    const own = await rowDue(ana, previousMonth(), previousMonth());
    expect([own.paid, own.overdue, own.skipped]).toEqual([false, false, true]);
  });

  it("d55_pagar_after_nao_paguei_books_another_amount", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await autoPayOn(ana, today());
    const of = monthText(previousMonth());
    await ana.delete(`${payUri(bill)}?month=${of}`);
    const on = addDays(previousMonth(), 14);

    const { status, body: paid } = await ana.post(`${payUri(bill)}?month=${of}`, { date: on, amount: "1550.00" });
    await autoPayOn(ana, today());

    expect(status, JSON.stringify(paid)).toBe(201);
    expect(await paymentsOf(bill)).toEqual([
      [on, "1550.00"],
      [thisMonth(), "1500.00"],
    ]);
  });

  it("d55_an_early_payment_is_kept", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    const early = await ana.post(`${payUri(bill)}?month=${monthText(nextMonth())}`, {
      date: nextMonth(),
      amount: "1400.00",
    });
    expect(early.status, JSON.stringify(early.body)).toBe(201);
    await owingSince(previousMonth());

    await autoPayOn(ana, nextMonth());

    expect(await paymentsOf(bill)).toEqual([
      [previousMonth(), "1500.00"],
      [thisMonth(), "1500.00"],
      [nextMonth(), "1400.00"],
    ]);
  });

  it("d55_parar_and_the_last_parcela_bound_auto_pay", async () => {
    const ana = await anotherUser("ana@example.com");
    const plan = await create(ana, {
      name: "Fies",
      amount: "300",
      due_day: 1,
      category_id: await categoryId(ana, "Aluguel"),
    });
    const bill = await rentBehind(ana);
    await db().execute(sql`UPDATE recurring_bills SET last_month = ${previousMonth()}::date`);
    await db().execute(sql`UPDATE recurring_bills SET installments = 2 WHERE id = ${String(plan.id)}::uuid`);
    await db().execute(sql`DELETE FROM transactions`);
    await owingSince(addMonths(twoMonthsBack(), -1));

    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual(paidOn([twoMonthsBack(), previousMonth()], "1500.00"));
    expect(await paymentsOf(plan)).toEqual(paidOn([twoMonthsBack(), previousMonth()], "300.00"));
  });

  it("d55_a_category_no_longer_bill_is_not_paid", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await db().execute(
      sql`UPDATE categories SET kind = 'daily', color = 'cat-24' WHERE id = ${String(bill.category_id)}::uuid`,
    );

    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual([]);
    expect(await autoPaidThrough(bill)).toBe(today());
  });

  it("d55_only_the_callers_bills_pay_themselves", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const theirs = await rentBehind(bia);
    const bill = await rentBehind(ana);

    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toHaveLength(2);
    expect(await paymentsOf(theirs)).toEqual([]);
    expect(await autoPaidThrough(theirs)).toBe(addDays(previousMonth(), -1));
    await autoPayOn(bia, today());
    expect(await paymentsOf(theirs)).toHaveLength(2);
  });

  it("d55_a_caught_up_user_takes_no_entry_lock", async () => {
    const ana = await anotherUser("ana@example.com");
    await rentBehind(ana);
    const id = await userId(ana);
    await autoPay(db(), id, today());
    const lock = await holdEntries(id);
    let timer: NodeJS.Timeout | undefined;

    try {
      const caughtUp = await Promise.race([
        autoPay(db(), id, today()).then(() => "done"),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("timed out"), 5000);
        }),
      ]);
      expect(caughtUp).toBe("done");
    } finally {
      clearTimeout(timer);
      await commit(lock);
    }
  });

  it("d55_any_signed_in_request_catches_up", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);

    const { status, body } = await ana.get(`/api/reports/categories?month=${monthText(thisMonth())}`);

    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.spent_total).toBe("1500.00");
    expect((await month(ana, monthText(thisMonth()))).map((row) => [row.recurring_bill_id, row.amount])).toEqual([
      [bill.id, "1500.00"],
    ]);
  });

  it("d55_concurrent_reads_write_one_payment", async () => {
    const ana = await anotherUser("ana@example.com");
    const id = await userId(ana);
    const bill = await rentBehind(ana);
    const lock = await holdEntries(id);

    const uri = `/api/months/${monthText(thisMonth())}`;
    const [one, other] = await behind(lock, 2, Promise.all([ana.get(uri), ana.get(uri)]));

    expect([one.status, other.status]).toEqual([200, 200]);
    expect(await paymentsOf(bill)).toEqual(paidOn([previousMonth(), thisMonth()], "1500.00"));
  });

  it("d55_a_catch_up_and_a_pay_never_deadlock", async () => {
    const ana = await anotherUser("ana@example.com");
    const id = await userId(ana);
    const bill = await rentBehind(ana);
    const lock = await holdEntries(id);
    const catchUp = ana.get(BILLS);
    const pay = (async () => {
      await waiting(1);
      await setAutoPaidThrough(today());
      return ana.post(`${payUri(bill)}?month=${monthText(thisMonth())}`, { date: thisMonth() });
    })();

    const [caughtUp, paid] = await behind(lock, 2, Promise.all([catchUp, pay]));

    expect(caughtUp.status, JSON.stringify(caughtUp.body)).toBe(200);
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  });

  it("d55_a_failing_catch_up_answers_without_server_detail", async () => {
    const lines: string[] = [];
    const app = await buildWith(recordingMailer(), lines);
    try {
      const ana = await anotherUser("ana@example.com", app);
      const bill = await rentBehind(ana);
      await db().execute(sql`
        CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'secret detail'; END $$;
        CREATE TRIGGER refuse BEFORE INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION refuse();`);

      const { status, body } = await ana.get(BILLS);

      expect(status, JSON.stringify(body)).toBe(200);
      expect(JSON.stringify(body)).not.toContain("secret");
      expect(await paymentsOf(bill)).toEqual([]);
      const line = await lineOf(lines, "auto-pay catch-up failed");
      expect(line).toContain('"level":50');
      expect(line).not.toContain("secret");
    } finally {
      await db().execute(sql`DROP TRIGGER IF EXISTS refuse ON transactions; DROP FUNCTION IF EXISTS refuse();`);
      await app.close();
    }
  });

  it("sol295_retomar_restarts_from_yesterday_and_variable_moves_nothing", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    const uri = billUri(bill);
    const yesterday = new Date(Date.parse(`${today()}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    await ana.patch(uri, { active: false });
    await endLastMonth();
    await ana.get(BILLS);
    expect(await autoPaidThrough(bill)).toBe(today());

    const resumed = await ana.patch(uri, { active: true });
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect(await autoPaidThrough(bill)).toBe(yesterday);
    await ana.patch(uri, { variable: true });
    expect(await autoPaidThrough(bill)).toBe(today());
    await ana.patch(uri, { name: "Casa" });
    expect(await autoPaidThrough(bill)).toBe(today());
    const fixed = await ana.patch(uri, { variable: false });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(await autoPaidThrough(bill)).toBe(today());
  });
});

describe("settlement on the due day (SOL-295)", () => {
  const luz = async (user: Session): Promise<Row> =>
    create(user, {
      name: "Luz",
      amount: "180",
      due_day: 10,
      variable: true,
      category_id: await categoryId(user, "Luz"),
    });

  const c6 = (user: Session, dueDay = 15): Promise<Row> =>
    create(user, { name: "C6", due_day: dueDay, closing_day: 5 });

  const buy = async (user: Session, card: Row, date: string, amount: string): Promise<Row> =>
    entry(user, { date, amount, kind: "daily", category_id: await categoryId(user, "Mercado"), card_id: card.id });

  const saldo = async (user: Session): Promise<unknown> => (await monthView(user, today())).balance_today;

  const faturaTotal = async (user: Session, card: Row, first: string): Promise<unknown> => {
    const { status, body } = await user.get(`/api/months/${monthText(first)}/faturas/${String(card.id)}`);
    expect(status, JSON.stringify(body)).toBe(200);
    return body.total;
  };

  const excluir = async (user: Session, bill: Row, first: string) => {
    const paid = (await month(user, monthText(first))).find((row) => row.recurring_bill_id === bill.id);
    expect((await user.delete(entryUri(paid ?? {}))).status).toBe(204);
  };

  it("sol295_a_variable_conta_settles_at_its_estimate", async () => {
    const ana = await openedOn(NOVEMBER);
    const light = await luz(ana);
    onDay("2026-11-09");
    expect(await saldo(ana)).toBe("1000.00");
    onDay("2026-11-10");

    expect(await saldo(ana)).toBe("820.00");
    expect(await paymentsOf(light)).toEqual([["2026-11-10", "180.00"]]);

    const [paid] = await month(ana, "2026-11");
    const edited = await ana.patch(entryUri(paid ?? {}), { amount: "212.40" });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await saldo(ana)).toBe("787.60");
    expect((await ana.list(BILLS)).map((bill) => bill.amount)).toEqual(["180.00"]);

    await excluir(ana, light, NOVEMBER);
    onDay("2026-11-11");
    expect(await saldo(ana)).toBe("1000.00");
    expect((await rowDue(ana, NOVEMBER, "2026-11-10")).skipped).toBe(true);
  });

  it("sol295_a_variable_conta_settles_at_the_months_own_amount", async () => {
    const ana = await openedOn(NOVEMBER);
    const light = await luz(ana);
    expect((await ana.put(monthUri(light, NOVEMBER), { amount: "200.00", skipped: false })).status).toBe(204);
    onDay("2026-11-10");

    expect(await saldo(ana)).toBe("800.00");
  });

  it("sol295_a_fatura_settles_on_its_due_day", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    const empty = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-14");
    expect(await saldo(ana)).toBe("1000.00");
    onDay("2026-11-15");

    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
    expect(await paymentsOf(empty)).toEqual([]);
    const row = await rowDue(ana, NOVEMBER, "2026-11-15");
    expect([row.paid, row.skipped]).toEqual([true, false]);
  });

  it("sol297_a_limit_below_the_fatura_changes_no_answer", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-08", "70");
    const answers = async (): Promise<Row[]> => {
      const uris = [
        "/api/months/2026-11",
        "/api/months/2026-12",
        `/api/months/2026-11/faturas/${String(card.id)}`,
        "/api/forecast",
        "/api/reports/year?year=2026",
      ];
      const responses = [];
      for (const uri of uris) responses.push(await ana.get(uri));
      expect(responses.map(({ status }) => status)).toEqual(uris.map(() => 200));
      return responses.map(({ body }) => body);
    };
    const before = await answers();

    expect((await ana.patch(billUri(card), { credit_limit: "100" })).body.credit_limit).toBe("100.00");

    expect(await answers()).toEqual(before);
  });

  it("sol295_an_archived_cards_fatura_settles", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    expect((await ana.delete(billUri(card))).status).toBe(204);
    onDay("2026-11-15");

    expect(await saldo(ana)).toBe("500.00");
  });

  it("sol295_a_part_paid_faturas_rest_settles_with_the_next_one", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "40");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-08", amount: "300" });
    onDay("2026-12-16");

    expect(await saldo(ana)).toBe("460.00");
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-08", "300.00"],
      ["2026-12-15", "240.00"],
    ]);
  });

  it("sol295_several_past_months_settle_once_each", async () => {
    const ana = await openedOn("2026-10-01");
    const light = await luz(ana);
    const card = await c6(ana);
    await buy(ana, card, "2026-10-02", "100");
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-16");

    for (const request of ["first", "second"]) {
      expect(await saldo(ana), request).toBe("40.00");
      expect(await paymentsOf(light), request).toEqual(paidOn(["2026-10-10", "2026-11-10"], "180.00"));
      expect(await paymentsOf(card), request).toEqual([
        ["2026-10-15", "100.00"],
        ["2026-11-15", "500.00"],
      ]);
    }
  });

  it("sol295_two_parallel_requests_settle_one_set", async () => {
    const ana = await openedOn("2026-10-01");
    const id = await userId(ana);
    const light = await luz(ana);
    const card = await c6(ana);
    await buy(ana, card, "2026-10-02", "100");
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-16");
    const lock = await holdEntries(id);

    const [one, other] = await behind(lock, 2, Promise.all([ana.get(BILLS), ana.get(BILLS)]));

    expect([one.status, other.status]).toEqual([200, 200]);
    expect(await paymentsOf(light)).toEqual(paidOn(["2026-10-10", "2026-11-10"], "180.00"));
    expect(await paymentsOf(card)).toEqual([
      ["2026-10-15", "100.00"],
      ["2026-11-15", "500.00"],
    ]);
  });

  it("sol295_only_the_callers_faturas_settle", async () => {
    const ana = await openedOn(NOVEMBER);
    const bia = await anotherUser("bia@example.com");
    await openAt(bia, "1000", NOVEMBER);
    const card = await c6(ana);
    const theirs = await c6(bia);
    await buy(ana, card, "2026-11-02", "500");
    await buy(bia, theirs, "2026-11-02", "70");
    onDay("2026-11-15");

    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(theirs)).toEqual([]);
    expect(await saldo(bia)).toBe("930.00");
  });

  it("sol295_excluir_of_a_settled_fatura_carries_it", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-20");
    expect(await saldo(ana)).toBe("500.00");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("300.00");

    await excluir(ana, card, NOVEMBER);

    expect(await saldo(ana)).toBe("1000.00");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("800.00");
    expect(await monthRows(card)).toEqual([[NOVEMBER, null, true]]);
    expect((await rowDue(ana, NOVEMBER, "2026-11-15")).skipped).toBe(true);
    expect(await paymentsOf(card)).toEqual([]);
  });

  it("sol295_excluir_of_an_early_fatura_payment_leaves_it_pending", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-14");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-14", amount: "500" });

    await excluir(ana, card, NOVEMBER);

    expect(await monthRows(card)).toEqual([]);
    const row = await rowDue(ana, NOVEMBER, "2026-11-15");
    expect([row.paid, row.skipped, row.lands_on]).toEqual([false, false, "2026-11-15"]);
    onDay("2026-11-15");
    expect(await saldo(ana)).toBe("500.00");
  });

  it("sol295_a_period_delete_skips_a_due_fatura_only", async () => {
    const ana = await openedOn("2026-10-01");
    const card = await c6(ana);
    await buy(ana, card, "2026-10-20", "500");
    onDay("2026-11-16");
    await paidMonth(ana, card, DECEMBER, { date: "2026-11-16", amount: "20" });

    expect((await ana.delete(`${TRANSACTIONS}?period=2026-11`)).status).toBe(200);

    expect(await monthRows(card)).toEqual([[NOVEMBER, null, true]]);
  });

  it.each([
    { name: "conta", make: luz, due: "2026-11-10", coming: "2026-12-10", amount: "180.00" },
    { name: "card", make: c6, due: "2026-11-15", coming: "2026-12-15", amount: "500.00" },
  ])("sol295_unpay_skips_a_due_month_and_reopens_a_coming_one_$name", async ({ make, due, coming, amount }) => {
    const ana = await openedOn(NOVEMBER);
    const bill = await make(ana);
    if (bill.closing_day !== null) await buy(ana, bill, "2026-11-02", "500");
    onDay(due);
    await ana.get(BILLS);
    expect(await paymentsOf(bill)).toEqual([[due, amount]]);

    expect((await unpayMonth(ana, bill, NOVEMBER)).status).toBe(204);

    expect(await saldo(ana)).toBe("1000.00");
    expect(await paymentsOf(bill)).toEqual([]);
    expect(await monthRows(bill)).toEqual([[NOVEMBER, null, true]]);

    await paidMonth(ana, bill, DECEMBER, { date: due, amount });
    expect((await unpayMonth(ana, bill, DECEMBER)).status).toBe(204);

    expect(await monthRows(bill)).toEqual([[NOVEMBER, null, true]]);
    const row = await rowDue(ana, DECEMBER, coming);
    expect([row.paid, row.skipped, row.lands_on]).toEqual([false, false, coming]);
    expect((await unpayMonth(ana, bill, DECEMBER)).status, "nothing left to undo").toBe(404);
  });

  it.each([
    { name: "conta", make: luz, due: "2026-11-10", amount: "180.00" },
    { name: "card", make: c6, due: "2026-11-15", amount: "500.00" },
  ])("sol295_restore_on_the_due_day_settles_again_$name", async ({ make, due, amount }) => {
    const ana = await openedOn(NOVEMBER);
    const bill = await make(ana);
    if (bill.closing_day !== null) await buy(ana, bill, "2026-11-02", "500");
    onDay(due);
    await ana.get(BILLS);
    await excluir(ana, bill, NOVEMBER);

    expect((await ana.delete(monthUri(bill, NOVEMBER))).status).toBe(204);
    await ana.get(BILLS);

    expect(await paymentsOf(bill)).toEqual([[due, amount]]);
  });

  it("sol295_a_month_set_back_on_its_due_day_settles_again", async () => {
    const ana = await openedOn(NOVEMBER);
    const light = await luz(ana);
    onDay("2026-11-10");
    await ana.get(BILLS);
    await excluir(ana, light, NOVEMBER);

    expect((await ana.put(monthUri(light, NOVEMBER), { amount: "200.00", skipped: true })).status).toBe(204);
    await ana.get(BILLS);
    expect(await paymentsOf(light), "still skipped").toEqual([]);
    expect((await ana.put(monthUri(light, NOVEMBER), { amount: "200.00", skipped: false })).status).toBe(204);
    await ana.get(BILLS);

    expect(await paymentsOf(light)).toEqual([["2026-11-10", "200.00"]]);
  });

  it("sol295_restore_of_a_past_month_changes_nothing", async () => {
    const ana = await openedOn(NOVEMBER);
    const light = await luz(ana);
    onDay("2026-11-11");
    await ana.get(BILLS);
    await excluir(ana, light, NOVEMBER);

    expect((await ana.delete(monthUri(light, NOVEMBER))).status).toBe(204);

    expect(await saldo(ana)).toBe("1000.00");
    expect(await paymentsOf(light)).toEqual([]);
    expect((await rowDue(ana, NOVEMBER, "2026-11-10")).skipped).toBe(true);
  });

  it("sol295_moving_the_due_day_from_25_to_5_on_day_10_settles", async () => {
    const ana = await openedOn(NOVEMBER);
    const bill = await create(ana, { ...rent(await categoryId(ana, "Aluguel")), due_day: 25 });
    onDay("2026-11-10");
    await ana.get(BILLS);

    expect((await ana.patch(billUri(bill), { due_day: 5 })).status).toBe(200);
    await ana.get(BILLS);

    expect(await paymentsOf(bill)).toEqual([["2026-11-05", "2259.56"]]);
  });

  it("sol295_moving_a_cards_due_day_behind_today_settles_its_fatura", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-16");
    await ana.get(BILLS);

    expect((await ana.patch(billUri(card), { due_day: 15 })).status).toBe(200);
    await ana.get(BILLS);

    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
  });

  it("sol295_moving_the_due_day_between_past_days_writes_nothing", async () => {
    const ana = await openedOn(NOVEMBER);
    const bill = await create(ana, rent(await categoryId(ana, "Aluguel")));
    await setAutoPaidThrough("2026-11-10");
    onDay("2026-11-10");

    expect((await ana.patch(billUri(bill), { due_day: 8 })).status).toBe(200);
    await ana.get(BILLS);

    expect(await paymentsOf(bill)).toEqual([]);
  });

  it("sol295_paying_a_deleted_fatura_after_the_next_settled_counts_once", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-20");
    await ana.get(BILLS);
    await excluir(ana, card, NOVEMBER);
    onDay("2026-12-16");
    expect(await saldo(ana)).toBe("200.00");
    expect(await paymentsOf(card)).toEqual([["2026-12-15", "800.00"]]);

    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-20", amount: "500" });

    expect(await paymentsOf(card)).toEqual([
      ["2026-11-20", "500.00"],
      ["2026-12-15", "300.00"],
    ]);
    expect(await saldo(ana)).toBe("200.00");

    expect((await unpayMonth(ana, card, NOVEMBER)).status).toBe(204);

    expect(await paymentsOf(card)).toEqual([["2026-12-15", "800.00"]]);
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_a_new_closing_day_keeps_past_payments_full", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-12-16");
    await ana.get(BILLS);

    expect((await ana.patch(billUri(card), { closing_day: 8 })).status).toBe(200);
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "800.00"]]);
    expect(await saldo(ana)).toBe("200.00");

    expect((await ana.patch(billUri(card), { closing_day: 5 })).status).toBe(200);
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-15", "500.00"],
      ["2026-12-15", "300.00"],
    ]);

    expect((await ana.patch(billUri(card), { name: "Roxinho" })).status).toBe(200);
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_a_due_day_moved_behind_today_leaves_the_next_early_payment_alone", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-16");
    await paidMonth(ana, card, DECEMBER, { date: "2026-11-16", amount: "300" });

    expect((await ana.patch(billUri(card), { due_day: 15 })).status).toBe(200);
    await ana.get(BILLS);

    expect(await paymentsOf(card)).toEqual([
      ["2026-11-15", "500.00"],
      ["2026-11-16", "300.00"],
    ]);
  });

  it("sol295_restore_on_the_due_day_lowers_the_next_early_payment", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-15");
    await ana.get(BILLS);
    await excluir(ana, card, NOVEMBER);
    await paidMonth(ana, card, DECEMBER, { date: "2026-11-15", amount: "800" });

    expect((await ana.delete(monthUri(card, NOVEMBER))).status).toBe(204);

    expect(await saldo(ana)).toBe("200.00");
    expect((await paymentsOf(card)).map(([, amount]) => amount).sort()).toEqual(["300.00", "500.00"]);
  });

  it("sol295_a_due_day_that_empties_a_paid_month_charges_nothing_early", async () => {
    const ana = await openedOn("2026-10-01");
    const card = await create(ana, { name: "C6", due_day: 5, closing_day: 28 });
    await buy(ana, card, "2026-10-10", "500");
    await buy(ana, card, "2026-11-03", "300");
    onDay("2026-11-10");
    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-05", "500.00"]]);

    expect((await ana.patch(billUri(card), { due_day: 29 })).status).toBe(200);

    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(card)).toEqual([["2026-10-29", "500.00"]]);
    expect(await rowDue(ana, NOVEMBER, "2026-11-29")).toMatchObject({ paid: false, lands_on: "2026-11-29" });
    onDay("2026-11-29");
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_a_closing_day_never_raises_an_early_payment", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "100");
    await buy(ana, card, "2026-11-08", "300");
    onDay("2026-11-10");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "100" });

    expect((await ana.patch(billUri(card), { closing_day: 20 })).status).toBe(200);

    expect(await saldo(ana)).toBe("900.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "100.00"]]);
    expect(await faturaTotal(ana, card, NOVEMBER)).toBe("400.00");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("300.00");
    onDay("2026-12-25");
    expect(await saldo(ana)).toBe("600.00");
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-10", "100.00"],
      ["2026-12-25", "300.00"],
    ]);
  });

  it("sol295_a_regroup_fills_the_oldest_coming_month_and_carries_its_rest_once", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "100");
    await buy(ana, card, "2026-11-08", "300");
    await buy(ana, card, "2026-12-22", "70");
    onDay("2026-11-10");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "100" });
    await paidMonth(ana, card, "2027-01-01", { date: "2026-11-10", amount: "70" });

    expect((await ana.patch(billUri(card), { closing_day: 20 })).status).toBe(200);

    expect(await saldo(ana)).toBe("830.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "170.00"]]);
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("230.00");
    expect(await faturaTotal(ana, card, "2027-01-01")).toBe("70.00");
    onDay("2027-01-25");
    expect(await saldo(ana)).toBe("530.00");
  });

  it("sol295_a_month_moved_behind_today_takes_the_money_of_the_spends_it_receives", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-07", "300");
    await buy(ana, card, "2026-12-08", "400");
    onDay("2026-11-16");
    await paidMonth(ana, card, DECEMBER, { date: "2026-11-16", amount: "300" });

    expect((await ana.patch(billUri(card), { due_day: 15, closing_day: 10 })).status).toBe(200);

    expect(await saldo(ana)).toBe("200.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-15", "800.00"]]);
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("400.00");
  });

  const paidEarlyThenClosingOn20 = async (): Promise<{ ana: Session; card: Row; purchases: Row[] }> => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    const purchases = [await buy(ana, card, "2026-11-02", "100"), await buy(ana, card, "2026-11-08", "300")];
    onDay("2026-11-10");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "100" });
    expect((await ana.patch(billUri(card), { closing_day: 20 })).status).toBe(200);
    return { ana, card, purchases };
  };

  it("sol295_an_early_payment_its_month_no_longer_holds_is_given_back", async () => {
    const { ana, card } = await paidEarlyThenClosingOn20();

    expect((await ana.patch(billUri(card), { closing_day: 1 })).status).toBe(200);

    expect(await paymentsOf(card)).toEqual([]);
    expect(await saldo(ana)).toBe("1000.00");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("400.00");
    onDay("2027-03-01");
    expect(await saldo(ana)).toBe("600.00");
    expect(await paymentsOf(card)).toEqual([["2026-12-25", "400.00"]]);
  });

  it("sol295_deleting_the_purchases_of_a_regrouped_fatura_gives_its_payment_back", async () => {
    const { ana, card, purchases } = await paidEarlyThenClosingOn20();

    for (const purchase of purchases) expect((await ana.delete(entryUri(purchase))).status).toBe(204);

    expect(await paymentsOf(card)).toEqual([]);
    expect(await saldo(ana)).toBe("1000.00");
  });

  it("sol295_a_part_payment_goes_down_to_the_total_of_a_month_that_shrinks", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-04", "300");
    onDay("2026-11-10");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "600" });

    expect((await ana.patch(billUri(card), { closing_day: 3 })).status).toBe(200);

    expect(await paymentsOf(card)).toEqual([["2026-11-10", "500.00"]]);
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("300.00");
    onDay("2026-12-25");
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_a_payment_above_its_fatura_stays_when_a_purchase_is_deleted", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana, 25);
    await buy(ana, card, "2026-11-02", "500");
    const returned = await buy(ana, card, "2026-11-04", "300");
    onDay("2026-11-10");
    await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "900" });

    expect((await ana.delete(entryUri(returned))).status).toBe(204);

    expect(await paymentsOf(card)).toEqual([["2026-11-10", "900.00"]]);
  });

  it.each([{ deletedOn: "2026-12-15" }, { deletedOn: "2026-12-16" }])(
    "sol295_a_closing_day_never_charges_a_fatura_deleted_on_$deletedOn",
    async ({ deletedOn }) => {
      const ana = await openedOn(NOVEMBER);
      const card = await c6(ana);
      await buy(ana, card, "2026-11-08", "500");
      onDay(deletedOn);
      expect(await saldo(ana)).toBe("500.00");
      await excluir(ana, card, DECEMBER);

      for (const closingDay of [10, 5, 10]) {
        expect((await ana.patch(billUri(card), { closing_day: closingDay })).status).toBe(200);
        expect(await saldo(ana)).toBe("1000.00");
        expect(await paymentsOf(card)).toEqual([]);
        expect(await faturaTotal(ana, card, "2027-01-01")).toBe("500.00");
      }
      onDay("2027-03-01");
      expect(await saldo(ana)).toBe("500.00");
      expect(await paymentsOf(card)).toEqual([["2027-01-15", "500.00"]]);
    },
  );

  it("sol295_a_paid_month_does_not_grow_by_the_purchases_of_a_deleted_one", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-08", "300");
    onDay("2026-12-16");
    await ana.get(BILLS);
    await excluir(ana, card, DECEMBER);

    expect((await ana.patch(billUri(card), { closing_day: 10 })).status).toBe(200);

    expect(await paymentsOf(card)).toEqual([["2026-11-15", "500.00"]]);
    expect(await faturaTotal(ana, card, "2027-01-01")).toBe("300.00");
    onDay("2027-01-15");
    expect(await saldo(ana)).toBe("200.00");
  });

  it("sol295_new_days_that_put_a_deleted_fatura_ahead_of_today_charge_nothing", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-08", "500");
    await buy(ana, card, "2026-12-06", "400");
    onDay("2026-12-20");
    await ana.get(BILLS);
    await excluir(ana, card, DECEMBER);

    expect((await ana.patch(billUri(card), { due_day: 25, closing_day: 10 })).status).toBe(200);

    expect(await paymentsOf(card)).toEqual([]);
    expect(await faturaTotal(ana, card, "2027-01-01")).toBe("900.00");
    onDay("2027-01-25");
    expect(await saldo(ana)).toBe("100.00");
  });

  it.each([{ today: "2027-01-03" }, { today: "2027-01-04" }])(
    "sol295_closing_days_never_charge_the_rest_of_a_lowered_payment_on_$today",
    async ({ today }) => {
      const ana = await openedOn(NOVEMBER);
      const card = await create(ana, { name: "C6", due_day: 3, closing_day: 20 });
      await buy(ana, card, "2026-11-22", "500");
      onDay("2027-01-03");
      expect(await saldo(ana)).toBe("500.00");
      onDay(today);
      const paid = (await month(ana, "2027-01")).find((row) => row.recurring_bill_id === card.id);
      expect((await ana.patch(entryUri(paid ?? {}), { amount: "100" })).status).toBe(200);
      expect(await saldo(ana)).toBe("900.00");

      const balances: unknown[] = [];
      for (const closingDay of [25, 20, 25]) {
        expect((await ana.patch(billUri(card), { closing_day: closingDay })).status).toBe(200);
        balances.push(await saldo(ana));
      }

      expect(balances).toEqual(["900.00", "1000.00", "1000.00"]);
      onDay("2027-02-03");
      expect(await saldo(ana)).toBe("500.00");
    },
  );

  it.each([{ today: "2027-01-03" }, { today: "2027-01-04" }])(
    "sol295_new_days_never_charge_a_deleted_fatura_to_a_paid_month_on_$today",
    async ({ today }) => {
      const ana = await openedOn(NOVEMBER);
      const card = await create(ana, { name: "C6", due_day: 3, closing_day: 20 });
      await buy(ana, card, "2026-11-08", "20");
      await buy(ana, card, "2026-11-21", "80");
      onDay("2027-01-03");
      expect(await saldo(ana)).toBe("900.00");
      onDay(today);
      await excluir(ana, card, "2027-01-01");

      for (const days of [
        { closing_day: 1 },
        { closing_day: 20 },
        { closing_day: 28 },
        { due_day: 10 },
        { due_day: 3 },
      ]) {
        expect((await ana.patch(billUri(card), days)).status).toBe(200);
        expect(await saldo(ana), JSON.stringify(days)).toBe("980.00");
        expect(await paymentsOf(card)).toEqual([["2026-12-03", "20.00"]]);
      }
      onDay("2027-02-03");
      expect(await saldo(ana)).toBe("900.00");
    },
  );

  it.each([
    { days: { closing_day: 10 }, paidOn: "2026-11-15" },
    { days: { due_day: 14 }, paidOn: "2026-12-15" },
  ])("sol295_an_untouched_fatura_due_today_settles_before_new_days_$days", async ({ days, paidOn: settledOn }) => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-08", "500");
    onDay("2026-12-15");

    expect((await ana.patch(billUri(card), days)).status).toBe(200);

    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(card)).toEqual([[settledOn, "500.00"]]);
  });

  it("sol295_a_payments_new_date_keeps_its_month", async () => {
    const ana = await openedOn(NOVEMBER);
    const light = await luz(ana);
    onDay("2026-12-02");
    expect(await saldo(ana)).toBe("820.00");
    const [paid] = await month(ana, "2026-11");

    const edited = await ana.patch(entryUri(paid ?? {}), { date: "2026-12-01" });

    expect([edited.status, edited.body.bill_month]).toEqual([200, "2026-11"]);
    expect(await rowDue(ana, NOVEMBER, "2026-11-10")).toMatchObject({ paid: true, payment_date: "2026-12-01" });
    onDay("2026-12-10");
    expect(await saldo(ana)).toBe("640.00");
    expect(await paymentsOf(light)).toEqual(paidOn(["2026-12-01", "2026-12-10"], "180.00"));
  });

  it("sol295_a_fatura_payment_never_moves_to_an_empty_fatura", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    onDay("2026-11-10");
    const paid = await paidMonth(ana, card, NOVEMBER, { date: "2026-11-10", amount: "500" });

    expectInvalid(await ana.patch(entryUri(paid), { bill_month: "2026-12" }), "bill_month");

    expect(await faturaTotal(ana, card, DECEMBER)).toBe("0.00");
    onDay("2026-12-16");
    expect(await saldo(ana)).toBe("500.00");
    expect(await paymentsOf(card)).toEqual([["2026-11-10", "500.00"]]);
  });

  it("sol295_a_late_catch_up_lowers_the_next_fatura_paid_with_the_carry", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await c6(ana);
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-20");
    await setAutoPaidThrough("2026-11-20");
    await paidMonth(ana, card, DECEMBER, { date: "2026-11-20", amount: "800" });
    await setAutoPaidThrough("2026-11-14");

    expect(await saldo(ana)).toBe("200.00");
    expect(await paymentsOf(card)).toEqual([
      ["2026-11-15", "500.00"],
      ["2026-11-20", "300.00"],
    ]);
  });

  it("sol295_a_variable_conta_into_a_cofrinho_settles_and_fills_it", async () => {
    const ana = await openedOn(NOVEMBER);
    const reserva = await createReserva(ana);
    const guardar = { name: "Guardar", amount: "100", due_day: 10, variable: true, category_id: reserva };
    const bill = await create(ana, guardar);
    onDay("2026-11-10");

    expect(await saldo(ana)).toBe("900.00");
    expect(await balanceOf(reserva)).toBe("100.00");

    await excluir(ana, bill, NOVEMBER);
    expect(await saldo(ana)).toBe("1000.00");
    expect(await balanceOf(reserva)).toBe("0.00");
  });

  it.each([
    { november: "deleted", december: "800.00" },
    { november: "paid", december: "300.00" },
  ])("sol295_the_opening_date_moved_there_and_back_counts_a_$november_fatura_once", async ({ november, december }) => {
    const ana = await openedOn("2026-10-01");
    const card = await c6(ana);
    await buy(ana, card, "2026-10-02", "100");
    await buy(ana, card, "2026-11-02", "500");
    await buy(ana, card, "2026-11-06", "300");
    onDay("2026-11-21");
    expect(await saldo(ana)).toBe("400.00");
    if (november === "deleted") await excluir(ana, card, NOVEMBER);

    await openAt(ana, "1000", "2026-11-20");
    expect(await saldo(ana)).toBe("1000.00");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe("300.00");

    await openAt(ana, "1000", "2026-10-01");
    expect(await faturaTotal(ana, card, DECEMBER)).toBe(december);
    onDay("2026-12-16");
    expect(await saldo(ana)).toBe("100.00");
  });

  it("sol295_writes_on_a_card_leave_another_users_card_alone", async () => {
    const ana = await openedOn(NOVEMBER);
    const bia = await anotherUser("bia@example.com");
    await openAt(bia, "1000", NOVEMBER);
    const [card, theirs] = [await c6(ana, 25), await c6(bia, 25)];
    for (const [user, own] of [
      [ana, card],
      [bia, theirs],
    ] as const) {
      await buy(user, own, "2026-11-02", "500");
      await buy(user, own, "2026-11-08", "300");
      await paidMonth(user, own, NOVEMBER, { date: NOVEMBER, amount: "500" });
      await paidMonth(user, own, DECEMBER, { date: NOVEMBER, amount: "300" });
    }

    expect((await ana.patch(billUri(card), { closing_day: 20 })).status).toBe(200);
    expect(await paymentsOf(card)).toEqual([[NOVEMBER, "800.00"]]);
    expect((await ana.delete(`${TRANSACTIONS}?period=all`)).status).toBe(200);

    expect((await cardLedger(db(), await userId(ana), [String(theirs.id)], NOVEMBER)).cards).toEqual([]);
    expect(await paymentsOf(theirs)).toEqual([
      [NOVEMBER, "300.00"],
      [NOVEMBER, "500.00"],
    ]);
    expect(await saldo(bia)).toBe("200.00");
  });

  it("sol295_the_migration_keeps_older_months_unwritten", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", twoMonthsBack());
    const dueToday = { amount: "180", due_day: Number(today().slice(8)), category_id: await categoryId(ana, "Luz") };
    const variable = await create(ana, { ...dueToday, name: "Luz", variable: true });
    const fixed = await create(ana, { ...dueToday, name: "Internet" });
    const card = await create(ana, uncategorizedCard());
    await owingSince(twoMonthsBack());
    const folder = join(import.meta.dirname, "../../../../../drizzle");

    const migration = await readFile(join(folder, "0004_settle_on_due_day.sql"), "utf8");
    const deployDay = "(now() AT TIME ZONE 'America/Sao_Paulo')::date";
    expect(migration).toContain(deployDay);

    await db().execute(sql.raw(migration.replace(deployDay, `'${today()}'::date`)));

    const yesterday = addDays(today(), -1);
    expect(await autoPaidThrough(variable)).toBe(yesterday);
    expect(await autoPaidThrough(card)).toBe(yesterday);
    expect(await autoPaidThrough(fixed), "a fixed conta catches up as before").toBe(addDays(twoMonthsBack(), -1));
    await autoPayOn(ana, today());
    expect(await paymentsOf(variable), "the deploy day settles, older months do not").toEqual([[today(), "180.00"]]);
  });
});

describe("bill months (D56)", () => {
  it("d56_a_months_own_amount_and_skip_show_in_that_month_only", async () => {
    const [ana, bill] = await anaWithRent();
    await setActiveSince(nextMonth());
    const uri = monthUri(bill, nextMonth());

    const own = await ana.put(uri, { amount: "2300.00", skipped: false });
    expect(own.status, JSON.stringify(own.body)).toBe(204);
    expect(await monthRows(bill)).toEqual([[nextMonth(), "2300.00", false]]);
    const [row] = rowsOf(await monthView(ana, nextMonth()));
    expect([row?.amount, row?.adjusted]).toEqual(["2300.00", true]);
    const [later] = rowsOf(await monthView(ana, addMonths(nextMonth(), 1)));
    expect([later?.amount, later?.adjusted]).toEqual(["2259.56", false]);

    const skip = await ana.put(uri, { amount: "2300.00", skipped: true });
    expect(skip.status, JSON.stringify(skip.body)).toBe(204);
    expect(await monthRows(bill)).toEqual([[nextMonth(), "2300.00", true]]);
    const skippedView = await monthView(ana, nextMonth());
    const [skippedRow] = rowsOf(skippedView);
    expect([skippedRow?.skipped, skippedRow?.lands_on]).toEqual([true, null]);
    expect(skippedView.projected_balance).toBe("1000.00");

    expect((await ana.delete(uri)).status).toBe(204);
    expect((await ana.delete(uri)).status, "idempotent").toBe(204);
    expect(await monthRows(bill)).toEqual([]);
    const [restored] = rowsOf(await monthView(ana, nextMonth()));
    expect([restored?.amount, restored?.skipped]).toEqual(["2259.56", false]);
  });

  it("d56_a_month_override_is_refused_on_cards_outside_the_run_paid_months_and_bad_bodies", async () => {
    const [ana, bill] = await anaWithRent();
    const skip = { skipped: true };

    expectRule(await ana.put(monthUri(bill, previousMonth()), skip), "month-outside-bill");
    for (const body of [{ skipped: false }, { amount: "0", skipped: false }, { amount: "1.001", skipped: false }]) {
      expectRule(await ana.put(monthUri(bill, nextMonth()), body), "validation");
    }
    const badMonth = `${billUri(bill)}/months/2026-13`;
    expectRule(await ana.put(badMonth, skip), "validation");
    expectRule(await ana.delete(badMonth), "validation");

    const paid = await ana.post(`${payUri(bill)}?month=${monthText(nextMonth())}`, { date: nextMonth() });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const conflict = await ana.put(monthUri(bill, nextMonth()), skip);
    expect(conflict.status, JSON.stringify(conflict.body)).toBe(409);
    expect(slug(conflict.body)).toBe("bill-already-paid");

    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    expectRule(await ana.put(monthUri(card, nextMonth()), skip), "card-month");
  });

  it("d56_another_users_or_an_archived_bill_takes_no_month_override", async () => {
    const [ana, bill] = await anaWithRent();
    const bob = await anotherUser("bob@example.com");
    const uri = monthUri(bill, nextMonth());

    expect((await bob.put(uri, { skipped: true })).status).toBe(404);
    expect((await bob.delete(uri)).status).toBe(404);
    expect(await scalar(sql`SELECT count(*)::int AS value FROM bill_months`)).toBe(0);

    expect((await ana.delete(billUri(bill))).status).toBe(204);
    expect((await ana.put(uri, { skipped: true })).status).toBe(404);
    expect((await ana.delete(uri)).status).toBe(404);

    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    expect((await ana.delete(billUri(card))).status).toBe(204);
    expect((await ana.put(monthUri(card, nextMonth()), { skipped: true })).status).toBe(404);
  });

  it("d56_pagar_on_a_skipped_month_books_the_bills_amount_and_wins", async () => {
    const [ana, bill] = await anaWithRent();
    await ana.put(monthUri(bill, nextMonth()), { skipped: true });

    const { status, body: paid } = await ana.post(`${payUri(bill)}?month=${monthText(nextMonth())}`, {
      date: nextMonth(),
    });

    expect(status, JSON.stringify(paid)).toBe(201);
    expect(paid.amount).toBe(bill.amount);
  });

  it("sol294_deleting_a_payment_skips_its_month_and_nao_paguei_still_owes_it", async () => {
    const [ana, bill] = await anaWithRent();
    await setActiveSince(previousMonth());
    await setAutoPaidThrough(today());
    const pay = async (month: string) => {
      const { status, body } = await ana.post(`${payUri(bill)}?month=${monthText(month)}`, { date: today() });
      expect(status, JSON.stringify(body)).toBe(201);
      return body;
    };
    await ana.put(monthUri(bill, nextMonth()), { amount: "2300.00", skipped: false });
    const paid = await pay(nextMonth());

    expect((await ana.delete(entryUri(paid))).status).toBe(204);

    expect(await monthRows(bill), "keeps the month's own amount").toEqual([[nextMonth(), "2300.00", true]]);
    const [row] = rowsOf(await monthView(ana, nextMonth()));
    expect([row?.skipped, row?.paid, row?.lands_on]).toEqual([true, false, null]);
    const [later] = rowsOf(await monthView(ana, addMonths(nextMonth(), 1)));
    expect(later?.skipped).toBe(false);

    await pay(addMonths(nextMonth(), 1));
    expect((await ana.delete(`${payUri(bill)}?month=${monthText(addMonths(nextMonth(), 1))}`)).status).toBe(204);
    expect(await monthRows(bill)).toHaveLength(1);
  });

  it.each([
    ["2300.00", [[nextMonth(), "2300.00", false]]],
    [null, []],
  ])("sol294_nao_paguei_after_a_deleted_payment_owes_the_month_again_with_own_amount_%s", async (amount, kept) => {
    const [ana, bill] = await anaWithRent();
    await setMonthRow(bill, nextMonth(), amount, true);
    const uri = `${payUri(bill)}?month=${monthText(nextMonth())}`;
    expect((await ana.post(uri, { date: today() })).status).toBe(201);

    expect((await ana.delete(uri)).status).toBe(204);

    expect(await monthRows(bill)).toEqual(kept);
    const [row] = rowsOf(await monthView(ana, nextMonth()));
    expect([row?.skipped, row?.paid]).toEqual([false, false]);
  });

  it("sol294_a_period_delete_skips_the_months_paid_in_it", async () => {
    const [ana, bill] = await anaWithRent();
    await setAutoPaidThrough(today());
    const { status, body } = await ana.post(`${payUri(bill)}?month=${monthText(nextMonth())}`, { date: today() });
    expect(status, JSON.stringify(body)).toBe(201);

    expect((await ana.delete(`/api/transactions?period=${monthText(today())}`)).status).toBe(200);

    expect(await monthRows(bill)).toEqual([[nextMonth(), null, true]]);
  });

  it("d56_a_month_override_waits_for_the_entry_lock", async () => {
    const [ana, bill] = await anaWithRent();
    await setAutoPaidThrough(today());
    const lock = await holdEntries(await userId(ana));

    const { status, body } = await behind(lock, 1, ana.put(monthUri(bill, nextMonth()), { skipped: true }));

    expect(status, JSON.stringify(body)).toBe(204);
  });

  it("d56_pagar_without_an_amount_books_the_months_own_amount", async () => {
    const [ana, bill] = await anaWithRent();
    await ana.put(monthUri(bill, nextMonth()), { amount: "2300.00", skipped: false });

    const { status, body: paid } = await ana.post(`${payUri(bill)}?month=${monthText(nextMonth())}`, {
      date: nextMonth(),
    });

    expect(status, JSON.stringify(paid)).toBe(201);
    expect(paid.amount).toBe("2300.00");
  });

  it("d56_the_catch_up_pays_the_months_own_amount_and_never_a_skipped_month", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await setMonthRow(bill, previousMonth(), null, true);
    await setMonthRow(bill, thisMonth(), "1600.00", false);

    await autoPayOn(ana, today());

    expect(await paymentsOf(bill)).toEqual(paidOn([thisMonth()], "1600.00"));
    expect(await rowDue(ana, thisMonth(), previousMonth()), "a skipped month is never carried").toEqual({});
    const own = await rowDue(ana, previousMonth(), previousMonth());
    expect([own.paid, own.overdue, own.skipped]).toEqual([false, false, true]);
  });

  it("sol295_a_variable_conta_pays_the_months_own_amount", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", twoMonthsBack());
    const light = await create(ana, {
      name: "Luz",
      amount: "200",
      due_day: 1,
      variable: true,
      category_id: await categoryId(ana, "Aluguel"),
    });
    await owingSince(previousMonth());
    await setMonthRow(light, thisMonth(), "180.00", false);

    await autoPayOn(ana, today());

    expect(await paymentsOf(light)).toEqual([
      [previousMonth(), "200.00"],
      [thisMonth(), "180.00"],
    ]);
  });
});

describe("the paid month (SOL-290)", () => {
  it("sol290_two_months_of_a_bill_are_paid_on_one_day_each_once", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");

    const december = await paidMonth(ana, bill, "2026-12-01", { date: "2027-01-04" });
    const january = await paidMonth(ana, bill, "2027-01-01", { date: "2027-01-04" });
    const again = await payMonth(ana, bill, "2026-12-01", { date: "2026-12-15" });

    expect([december.bill_month, january.bill_month]).toEqual(["2026-12", "2027-01"]);
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(slug(again.body)).toBe("bill-already-paid");
    expect(await paymentsOf(bill)).toEqual(paidOn(["2027-01-04", "2027-01-04"], "100.00"));
    expect((await month(ana, "2027-01")).map((row) => row.bill_month).sort()).toEqual(["2026-12", "2027-01"]);
  });

  it("sol290_only_an_off_month_payment_stores_its_month", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");

    const december = await paidMonth(ana, bill, "2026-12-01", { date: "2026-12-28" });
    const january = await paidMonth(ana, bill, "2027-01-01", { date: "2026-12-28" });
    const plain = await entry(ana, {
      date: "2026-12-28",
      amount: "5",
      kind: "bill",
      category_id: await categoryId(ana, "Aluguel"),
    });

    expect([await storedMonthOf(december), await storedMonthOf(january)]).toEqual([null, "2027-01-01"]);
    expect([december.bill_month, january.bill_month, plain.bill_month]).toEqual(["2026-12", "2027-01", null]);
  });

  it("sol290_undo_deletes_the_paid_month_only", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");
    const december = await paidMonth(ana, bill, "2026-12-01", { date: "2026-12-28" });
    await paidMonth(ana, bill, "2027-01-01", { date: "2026-12-30" });

    expect((await unpayMonth(ana, bill, "2027-01-01")).status).toBe(204);

    expect(await month(ana, "2026-12")).toEqual([december]);
    expect((await unpayMonth(ana, bill, "2027-01-01")).status).toBe(404);
  });

  it("sol290_undo_never_follows_the_payments_date", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");
    await paidMonth(ana, bill, "2026-12-01", { date: "2027-01-04" });

    expect((await unpayMonth(ana, bill, "2027-01-01")).status).toBe(404);
    expect((await unpayMonth(ana, bill, "2026-12-01")).status).toBe(204);

    expect(await paymentsOf(bill)).toEqual([]);
    expect(await rowDue(ana, "2026-12-01", "2026-12-28")).toMatchObject({ paid: false, payment_date: null });
  });

  it("sol290_auto_pay_never_pays_a_month_paid_early", async () => {
    const ana = await anotherUser("ana@example.com");
    const bill = await rentBehind(ana);
    await paidMonth(ana, bill, nextMonth(), { date: thisMonth(), amount: "1400.00" });
    await owingSince(previousMonth());

    await autoPayOn(ana, nextMonth());

    expect(await paymentsOf(bill)).toEqual([
      [previousMonth(), "1500.00"],
      [thisMonth(), "1400.00"],
      [thisMonth(), "1500.00"],
    ]);
    expect(await rowDue(ana, nextMonth(), nextMonth())).toMatchObject({ paid: true, payment_date: thisMonth() });
  });

  it("sol290_parar_and_the_plan_keep_the_paid_month_not_the_payments_date", async () => {
    const [ana, early] = await openedWithLuz(thisMonth());
    const late = await create(ana, { ...rent(await categoryId(ana, "Aluguel")), variable: true });
    const plan = await create(ana, fies(await categoryId(ana, "Internet"), addMonths(thisMonth(), 2)));
    await paidMonth(ana, early, nextMonth(), { date: today() });
    await paidMonth(ana, late, thisMonth(), { date: nextMonth() });
    await paidMonth(ana, plan, nextMonth(), { date: today() });

    expect((await ana.patch(billUri(early), { active: false })).body.last_month).toBe(nextMonth());
    expect((await ana.patch(billUri(late), { active: false })).body.last_month).toBe(thisMonth());
    expectInvalid(await ana.patch(billUri(plan), { installments: 3, last_month: thisMonth() }), "last_month");
  });

  it("sol290_a_month_before_the_opening_date_is_refused", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-10");

    expectRule(await payMonth(ana, bill, "2026-11-01", { date: "2026-12-15" }), "before-opening-date");
    expectRule(await payMonth(ana, bill, "2027-01-01", { date: "2026-12-09" }), "before-opening-date");
    expect(await paymentsOf(bill)).toEqual([]);

    await paidMonth(ana, bill, "2026-12-01", { date: "2026-12-10" });
  });

  it("sol290_an_early_payment_outlives_a_later_opening_date_and_leaves_with_its_dates_period", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");
    await paidMonth(ana, bill, "2027-01-01", { date: "2026-12-30" });
    await openAt(ana, "900", "2027-01-01");
    const january = () => rowDue(ana, "2027-01-01", "2027-01-28");

    expect(await january()).toMatchObject({ paid: true, payment_date: "2026-12-30" });

    expect((await ana.delete(`${TRANSACTIONS}?period=2026-12`)).body).toEqual({ deleted: 1 });
    expect(await january()).toMatchObject({ paid: false, payment_date: null });
  });

  it("sol290_a_month_paid_early_takes_no_override", async () => {
    const [ana, bill] = await openedWithLuz(thisMonth());
    await paidMonth(ana, bill, nextMonth(), { date: thisMonth() });
    const skip = { skipped: true };

    const settled = await ana.put(monthUri(bill, nextMonth()), skip);

    expect(settled.status, JSON.stringify(settled.body)).toBe(409);
    expect((await ana.put(monthUri(bill, thisMonth()), skip)).status).toBe(204);
  });

  it("sol295_a_part_paid_card_changes_its_closing_day_and_keeps_its_payments", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", previousMonth());
    const cards = await categoryId(ana, "Cartão");
    const late = await create(ana, porto(cards));
    const early = await create(ana, porto(cards));
    await paidMonth(ana, late, previousMonth(), { date: today(), amount: "5" });
    await paidMonth(ana, early, thisMonth(), { date: previousMonth(), amount: "5" });

    for (const [card, on] of [
      [late, today()],
      [early, previousMonth()],
    ] as const) {
      const { status, body } = await ana.patch(billUri(card), { closing_day: 28 });
      expect([status, body.closing_day], JSON.stringify(body)).toEqual([200, 28]);
      expect(await paymentsOf(card)).toEqual([[on, "5.00"]]);
    }
  });

  it("sol295_a_payment_edited_without_a_month_keeps_the_month_it_pays", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-01");
    const paid = await paidMonth(ana, bill, "2026-12-01", { date: "2027-01-04" });
    const edited = async (body: Row) => {
      const { status, body: saved } = await ana.patch(entryUri(paid), body);
      expect(status, JSON.stringify(saved)).toBe(200);
      return [saved.date, saved.bill_month, await storedMonthOf(paid)];
    };

    expect(await edited({ amount: "120" })).toEqual(["2027-01-04", "2026-12", "2026-12-01"]);
    expect(await edited({ date: "2027-01-05" })).toEqual(["2027-01-05", "2026-12", "2026-12-01"]);
    expect(await edited({ date: "2027-02-01", bill_month: null })).toEqual(["2027-02-01", "2026-12", "2026-12-01"]);
    expect(await edited({ bill_month: "2027-01" })).toEqual(["2027-02-01", "2027-01", "2027-01-01"]);
    expect(await edited({ date: "2027-01-04", bill_month: "2027-01" })).toEqual(["2027-01-04", "2027-01", null]);
  });

  it("sol290_an_edit_into_a_month_the_bill_cannot_take_changes_nothing", async () => {
    const [ana, bill] = await openedWithLuz("2026-12-10");
    const december = await paidMonth(ana, bill, "2026-12-01", { date: "2026-12-28" });
    const january = await paidMonth(ana, bill, "2027-01-01", { date: "2027-01-04" });
    const plain = await entry(ana, {
      date: "2026-12-28",
      amount: "5",
      kind: "bill",
      category_id: await categoryId(ana, "Aluguel"),
    });

    for (const [paid, body] of [
      [january, { bill_month: "2026-12" }],
      [december, { date: "2027-01-10", bill_month: "2027-01" }],
    ] as const) {
      const twice = await ana.patch(entryUri(paid), body);
      expect(twice.status, JSON.stringify(twice.body)).toBe(409);
      expect(slug(twice.body)).toBe("bill-already-paid");
    }
    expectRule(await ana.patch(entryUri(december), { bill_month: "2026-11" }), "before-opening-date");
    expectInvalid(await ana.patch(entryUri(december), { bill_month: "2026-13" }), "bill_month");
    expectInvalid(await ana.patch(entryUri(plain), { bill_month: "2026-12" }), "bill_month");

    expect(await month(ana, "2026-12")).toEqual(expect.arrayContaining([december, plain]));
    expect(await month(ana, "2027-01")).toEqual([january]);
  });

  it("sol290_an_edit_never_moves_a_payment_past_the_bills_end", async () => {
    const [ana, bill] = await openedWithLuz(thisMonth());
    const paid = await paidMonth(ana, bill, thisMonth(), { date: today() });
    expect((await ana.patch(billUri(bill), { active: false })).body.last_month).toBe(thisMonth());

    expectRule(await ana.patch(entryUri(paid), { bill_month: monthText(nextMonth()) }), "bill-ended");
    expect(await month(ana, monthText(thisMonth()))).toEqual([paid]);

    const late = await ana.patch(entryUri(paid), { date: nextMonth() });
    expect(late.status, JSON.stringify(late.body)).toBe(200);
  });

  it("sol290_a_payment_moved_to_the_next_month_settles_it_once", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", thisMonth());
    const category = await categoryId(ana, "Aluguel");
    const bill = await create(ana, { name: "Aluguel", amount: "100", due_day: 1, category_id: category });
    const paid = await paidMonth(ana, bill, thisMonth(), { date: today() });

    const moved = await ana.patch(entryUri(paid), { date: nextMonth(), bill_month: monthText(nextMonth()) });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await owingSince(nextMonth());
    await autoPayOn(ana, nextMonth());

    expect(await paymentsOf(bill)).toEqual(paidOn([nextMonth()], "100.00"));
    expect(await rowDue(ana, nextMonth(), nextMonth())).toMatchObject({ paid: true, payment_date: nextMonth() });
    expect(await rowDue(ana, thisMonth(), thisMonth())).toMatchObject({ paid: false, overdue: false, lands_on: null });
    expect((await monthView(ana, thisMonth())).balance_today).toBe("1000.00");
    expect((await monthView(ana, nextMonth())).projected_balance).toBe("900.00");
  });

  it("sol290_two_edits_of_a_payment_at_once_keep_both_changes", async () => {
    const [ana, bill] = await openedWithLuz(thisMonth());
    const paid = await paidMonth(ana, bill, thisMonth(), { date: today() });
    const lock = await holdSettings(await userId(ana));
    const month = ana.patch(entryUri(paid), { bill_month: monthText(nextMonth()) });
    const amount = (async () => {
      await waiting(1);
      return ana.patch(entryUri(paid), { amount: "120" });
    })();

    const answers = await behind(lock, 2, Promise.all([month, amount]));

    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    expect(await paymentsOf(bill)).toEqual(paidOn([today()], "120.00"));
    expect(await storedMonthOf(paid)).toBe(nextMonth());
  });

  it("sol290_a_month_paid_with_a_later_date_reads_paid_there_and_scheduled_in_the_current_month", async () => {
    const [ana, bill] = await openedWithLuz(previousMonth());
    await paidMonth(ana, bill, previousMonth(), { date: nextMonth() });
    const due = `${monthText(previousMonth())}-28`;
    const settled = { bill_id: bill.id, paid: true, overdue: false, payment_date: nextMonth() };

    expect(await rowDue(ana, previousMonth(), due)).toMatchObject(settled);
    expect(await rowDue(ana, thisMonth(), due)).toMatchObject(settled);
    expect(await rowDue(ana, nextMonth(), due)).toEqual({});
    expect((await monthView(ana, thisMonth())).balance_today).toBe("1000.00");
  });

  it("sol290_another_users_payment_is_not_found", async () => {
    const [ana, bill] = await openedWithLuz(thisMonth());
    const paid = await paidMonth(ana, bill, thisMonth(), { date: today() });
    const bia = await anotherUser("bia@example.com");

    expect((await bia.patch(entryUri(paid), { bill_month: monthText(nextMonth()) })).status).toBe(404);
    expect(await storedMonthOf(paid)).toBeNull();
  });

  it("sol295_a_payment_follows_the_spends_of_the_month_it_settles", async () => {
    const ana = await openedOn(NOVEMBER);
    const card = await create(ana, porto(await categoryId(ana, "Cartão")));
    const spend = { amount: "250", kind: "daily", category_id: await categoryId(ana, "Mercado"), card_id: card.id };
    const december = await entry(ana, { ...spend, date: "2026-11-20" });
    const january = await entry(ana, { ...spend, date: "2026-12-20" });
    const paid = await paidMonth(ana, card, DECEMBER, { date: "2027-01-04", amount: "250" });
    const edit = async (row: Row, amount: string) => {
      expect((await ana.patch(entryUri(row), { amount })).status).toBe(200);
    };

    await edit(january, "260");
    expect(await paymentsOf(card)).toEqual([["2027-01-04", "250.00"]]);
    await edit(december, "260");
    expect(await paymentsOf(card)).toEqual([["2027-01-04", "260.00"]]);

    expect((await ana.patch(entryUri(paid), { bill_month: "2027-01" })).status).toBe(200);

    await edit(december, "270");
    expect(await paymentsOf(card)).toEqual([["2027-01-04", "260.00"]]);
    await edit(january, "280");
    expect(await paymentsOf(card)).toEqual([["2027-01-04", "280.00"]]);
  });
});

describe("account ceilings", () => {
  it("an_account_holds_300_bills_and_cards_archived_included_even_under_parallel_creates", async () => {
    const user = await anotherUser("ana@example.com");
    const category = await categoryId(user, "Aluguel");
    await db().execute(sql`
      INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, active_since, auto_paid_through, archived_at)
      SELECT user_id, id, 'Antiga ' || number, 10, 5, ${today()}::date, ${today()}::date, now()
      FROM categories CROSS JOIN generate_series(1, 299) AS number WHERE id = ${category}::uuid`);

    const answers = await Promise.all([user.post(BILLS, rent(category)), user.post(BILLS, porto(category))]);

    expect(answers.map(({ status }) => status).sort(), JSON.stringify(answers)).toEqual([201, 422]);
    const refused = answers.find(({ status }) => status === 422)?.body ?? {};
    expect(slug(refused)).toBe("bill-limit");
    expect(refused.detail).toBe("Sua conta chegou ao limite de 300 contas fixas e cartões, contando os arquivados.");
  });
});
