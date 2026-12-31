import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { jsonRequest, type Session } from "../../../../../test/harness.ts";
import { addMonths, dueDate, firstOf, yearOf } from "../../../../shared/calendar/calendar.ts";
import { cofrinhoDays } from "../../../../shared/db/cofrinhos.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import {
  addDays,
  firstField,
  type Row,
  slug,
  TRANSACTIONS,
  uri,
  useTransactions,
} from "../../../transactions/__tests__/integration/helpers.ts";
import { nextContributions } from "../../repository.ts";

const {
  db,
  send,
  anotherUser,
  categoryId,
  openAt,
  opened,
  created,
  createReserva,
  deposit,
  month,
  count,
  wipe,
  behind,
  releaseWhenWaiting,
} = useTransactions();

const COFRINHOS = "/api/cofrinhos";

const reservaDeadline = (today: string): string => `${yearOf(today) + 1}-06-30`;

type Setup = { user: Session; today: string; reserva: string; viagem: string };

const setup = async (): Promise<Setup> => {
  const user = await anotherUser("ana@example.com");
  const today = todaySaoPaulo();
  await openAt(user, "0", firstOf(today));
  const reserva = await createReserva(user, { target: "10000", deadline: reservaDeadline(today) });
  const viagem = await createReserva(user, { target: "100" }, "Viagem");
  return { user, today, reserva, viagem };
};

const withdraw = (user: Session, id: string, body: Row) => user.post(`${COFRINHOS}/${id}/withdraw`, body);

const list = async (user: Session): Promise<Row> => {
  const { status, body } = await user.get(COFRINHOS);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

const items = (cofrinhos: Row): Row[] => cofrinhos.items as Row[];

const item = (cofrinhos: Row, name: string): Row => {
  const found = items(cofrinhos).find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`no ${name} in ${JSON.stringify(cofrinhos)}`);
  return found;
};

const balanceOf = async (user: Session, name: string): Promise<unknown> => item(await list(user), name).balance;

/** Day clamped to the month's last. */
const shiftMonths = (date: string, months: number): string =>
  dueDate(addMonths(firstOf(date), months), Number(date.slice(8, 10)));

/** A due day other than today's, so D55's auto-pay never deposits during the test. */
const notDueToday = (today: string): number => (today.slice(8, 10) === "28" ? 27 : 28);

const repeat = (user: Session, date: string, category: string, amount: string): Promise<Row> =>
  created(user, { date, amount, kind: "bill", category_id: category, repeat_months: 3 });

const amounts = async (user: Session, value: string): Promise<unknown[]> =>
  (await month(user, value)).map((entry) => entry.amount);

const expectSlug = ({ status, body }: { status: number; body: Row }, expected: string) => {
  expect(status, JSON.stringify(body)).toBe(422);
  expect(slug(body)).toBe(expected);
};

const createdId = ({ status, body }: { status: number; body: Row }): string => {
  expect(status, JSON.stringify(body)).toBe(201);
  return String(body.id);
};

const archive = async (cofrinho: string) => {
  await db().execute(sql`UPDATE categories SET archived_at = now() WHERE id = ${cofrinho}::uuid`);
};

const userId = async (email: string): Promise<string> => {
  const { rows } = await db().execute<{ id: string }>(sql`SELECT id FROM users WHERE email = ${email}`);
  return String(rows[0]?.id);
};

describe("cofrinhos", () => {
  it("no_cofrinho_yet_lists_nothing", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get(COFRINHOS);

    expect(status).toBe(200);
    expect(body).toEqual({ total_saved: "0.00", saved_this_month: "0.00", items: [] });
    expect((await send({ ...jsonRequest(COFRINHOS), method: "GET" })).statusCode).toBe(401);
  });

  it("a_deposit_then_a_resgate_leave_the_balance_progress_and_month", async () => {
    const { user, today, reserva } = await setup();
    await deposit(user, reserva, today, "500");

    const { status, body: resgate } = await withdraw(user, reserva, { date: today, amount: "200", note: " carro " });

    expect(status, JSON.stringify(resgate)).toBe(201);
    expect(resgate.kind).toBe("income");
    expect(resgate.amount).toBe("200.00");
    expect(resgate.note).toBe("carro");
    expect((resgate.category as Row).name).toBe("Resgate");
    expect(resgate.cofrinho_id).toBe(reserva);
    const cofrinhos = await list(user);
    expect(cofrinhos.total_saved).toBe("300.00");
    expect(cofrinhos.saved_this_month).toBe("300.00");
    const found = item(cofrinhos, "Reserva");
    expect([
      found.category_id,
      found.balance,
      found.target,
      found.deadline,
      found.progress_pct,
      found.done,
      found.parent,
      found.icon,
    ]).toEqual([reserva, "300.00", "10000.00", reservaDeadline(today), "3.0", false, false, "circle-dashed"]);
    expect(typeof found.monthly_suggestion, JSON.stringify(found)).toBe("string");
    const { body: view } = await user.get(`/api/months/${today.slice(0, 7)}`);
    const totals = view.totals as Row;
    expect([totals.saved, totals.income, totals.spent]).toEqual(["300.00", "0.00", "0.00"]);
    const entries = await month(user, today.slice(0, 7));
    expect(entries[0]?.cofrinho_id).toBe(reserva);
    expect(entries[1]?.cofrinho_id).toBeNull();
  });

  it("a_resgate_is_not_income_on_the_month_nor_in_the_report", async () => {
    const { user, today, reserva } = await setup();
    const salario = await categoryId(user, "Salário");
    await created(user, { date: today, amount: "1000", kind: "income", category_id: salario });
    await deposit(user, reserva, today, "4420");
    expect((await withdraw(user, reserva, { date: today, amount: "50" })).status).toBe(201);

    const { body: view } = await user.get(`/api/months/${today.slice(0, 7)}`);
    const { body: report } = await user.get(`/api/reports/categories?month=${today.slice(0, 7)}`);

    const totals = view.totals as Row;
    expect([totals.income, totals.saved, totals.performance]).toEqual(["1000.00", "4370.00", "-3370.00"]);
    expect((view.savings as Row).rate_pct).toBe("437.0");
    const day = (view.days as Row[]).find((entry) => entry.date === today);
    expect([day?.income, day?.withdrawn, day?.balance]).toEqual(["1000.00", "50.00", "-3370.00"]);
    expect(report.income_total).toBe(totals.income);
    expect((report.income as Row[]).map((share) => share.name)).toEqual(["Salário"]);
    expect(
      (report.groups as Row[]).every((group) => group.name !== "Resgate"),
      JSON.stringify(report),
    ).toBe(true);
  });

  it("a_done_cofrinho_goes_last_and_economia_shows_as_sem_objetivo_with_money", async () => {
    const { user, today, reserva, viagem } = await setup();
    const economia = await categoryId(user, "Economia");
    await deposit(user, viagem, today, "150");
    await deposit(user, reserva, today, "1");

    const before = await list(user);
    expect(items(before).map((entry) => entry.name)).toEqual(["Reserva", "Viagem"]);
    const done = item(before, "Viagem");
    expect([done.done, done.progress_pct, done.monthly_suggestion, done.deadline]).toEqual([true, "100.0", null, null]);

    await deposit(user, economia, today, "50");

    const after = await list(user);
    const semObjetivo = item(after, "Sem objetivo");
    expect([
      semObjetivo.category_id,
      semObjetivo.balance,
      semObjetivo.parent,
      semObjetivo.target,
      semObjetivo.progress_pct,
      semObjetivo.icon,
    ]).toEqual([economia, "50.00", true, null, null, "piggy-bank"]);
    expect(after.total_saved).toBe("201.00");
    expect(items(after)[2]?.name).toBe("Viagem");
  });

  it("a_resgate_is_refused_above_the_balance_before_the_opening_or_outside_a_cofrinho", async () => {
    const { user, today, reserva } = await setup();
    await deposit(user, reserva, today, "100");
    const aluguel = await categoryId(user, "Aluguel");
    const bia = await anotherUser("bia@example.com");

    for (const [id, body, expected] of [
      [reserva, { date: today, amount: "100.01" }, "insufficient-cofrinho"],
      [reserva, { date: "2000-01-01", amount: "1" }, "before-opening-date"],
      [aluguel, { date: today, amount: "1" }, "not-a-cofrinho"],
      [reserva, { date: today, amount: "0" }, "validation"],
      [reserva, { date: today, amount: "1", kind: "bill" }, "validation"],
    ] as const) {
      const { status, body: problem } = await withdraw(user, id, body);
      expect(status, `${JSON.stringify(body)} ${JSON.stringify(problem)}`).toBe(422);
      expect(slug(problem), JSON.stringify(body)).toBe(expected);
    }
    expect((await withdraw(bia, reserva, { date: today, amount: "1" })).status).toBe(404);
    expect((await withdraw(user, reserva, { date: today, amount: "100" })).status).toBe(201);
  });

  it("concurrent_resgates_never_take_the_cofrinho_below_zero", async () => {
    const { user, today, reserva } = await setup();
    await deposit(user, reserva, today, "100");
    const lock = await db().$client.connect();
    await lock.query("BEGIN");
    await lock.query("SELECT 1 FROM settings WHERE user_id = $1 FOR UPDATE", [await userId("ana@example.com")]);
    const resgate = () => withdraw(user, reserva, { date: today, amount: "60" });

    const [answers] = await Promise.all([Promise.all([resgate(), resgate()]), releaseWhenWaiting(lock, 2)]);

    expect(answers.map(({ status }) => status).sort()).toEqual([201, 422]);
    const refused = answers.find(({ status }) => status === 422);
    expect(slug(refused?.body ?? {})).toBe("insufficient-cofrinho");
    expect(await balanceOf(user, "Reserva")).toBe("40.00");
  });

  it("movements_list_deposits_and_resgates_newest_first", async () => {
    const { user, today, reserva, viagem } = await setup();
    await deposit(user, reserva, firstOf(today), "500");
    await deposit(user, viagem, today, "7");
    await withdraw(user, reserva, { date: today, amount: "200" });
    const path = `${COFRINHOS}/${reserva}/movements`;

    const { status, body } = await user.get(path);

    expect(status, JSON.stringify(body)).toBe(200);
    const movements = await user.list(path);
    expect(movements.map((entry) => [entry.kind, entry.amount])).toEqual([
      ["income", "200.00"],
      ["bill", "500.00"],
    ]);
    expect(await user.list(`${path}?limit=1`)).toHaveLength(1);
    for (const limit of ["0", "201"]) {
      const { status: refused, body: problem } = await user.get(`${path}?limit=${limit}`);
      expect(refused, limit).toBe(422);
      expect(firstField(problem)).toBe("limit");
    }
    for (const limit of ["abc", "1e2", ""]) {
      const { status: malformed, body: problem } = await user.get(`${path}?limit=${limit}`);
      expect(malformed, limit).toBe(400);
      expect(slug(problem)).toBe("bad-request");
    }
    const bia = await anotherUser("bia@example.com");
    expect((await bia.get(path)).status).toBe(404);
    const aluguel = await categoryId(user, "Aluguel");
    expectSlug(await user.get(`${COFRINHOS}/${aluguel}/movements`), "not-a-cofrinho");
  });

  it("the_month_param_picks_its_savings_and_a_bad_one_is_422", async () => {
    const { user, today, reserva } = await setup();
    const next = addMonths(firstOf(today), 1);
    await deposit(user, reserva, today, "300");
    await created(user, { date: next, amount: "50", kind: "bill", category_id: reserva, repeat_months: 2 });

    const defaulted = await list(user);
    const { body: current } = await user.get(`${COFRINHOS}?month=${today.slice(0, 7)}`);
    const { body: later } = await user.get(`${COFRINHOS}?month=${next.slice(0, 7)}`);
    const { status, body: problem } = await user.get(`${COFRINHOS}?month=2026-13`);

    expect(defaulted.saved_this_month).toBe("300.00");
    expect(current.saved_this_month).toBe("300.00");
    expect(later.saved_this_month).toBe("50.00");
    expect(status).toBe(422);
    expect(firstField(problem)).toBe("month");
  });

  it("the_next_contribution_is_the_earliest_future_member_of_the_users_series", async () => {
    const { user, today, reserva, viagem } = await setup();
    const first = firstOf(today);
    const economia = await categoryId(user, "Economia");
    const casa = createdId(await user.post("/api/categories", { name: "Reforma", kind: "bill", parent_id: economia }));
    await repeat(user, first, reserva, "100");
    const todays = await repeat(user, today, viagem, "40");
    const edited = await user.patch(`${uri(todays)}?scope=this`, { amount: "1" });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const next = addMonths(first, 1);
    const later = addMonths(first, 2);
    await created(user, {
      date: later,
      amount: "9",
      kind: "bill",
      category_id: casa,
      repeat_months: 3,
      repeat_every: "week",
    });
    const bia = await opened("bia@example.com", first);
    const biaEconomia = await categoryId(bia, "Economia");
    const biaReforma = createdId(
      await bia.post("/api/categories", { name: "Reforma", kind: "bill", parent_id: biaEconomia }),
    );
    await repeat(bia, first, biaReforma, "777");

    const cofrinhos = await list(user);

    const inAMonth = shiftMonths(today, 1);
    expect(item(cofrinhos, "Reserva").next_contribution).toEqual({
      amount: "100.00",
      day: 1,
      every: "month",
      date: next,
      until: later,
    });
    expect(item(cofrinhos, "Viagem").next_contribution).toEqual({
      amount: "40.00",
      day: Number(today.slice(8, 10)),
      every: "month",
      date: inAMonth,
      until: shiftMonths(today, 2),
    });
    expect(item(cofrinhos, "Reforma").next_contribution).toEqual({
      amount: "9.00",
      day: 1,
      every: "week",
      date: later,
      until: addDays(later, 14),
    });
  });

  it("sol197_a_monthly_series_from_the_31st_keeps_day_31_and_an_open_one_has_no_until", async () => {
    const { user, reserva } = await setup();
    const january = `${yearOf(todaySaoPaulo()) + 1}-01-31`;
    await repeat(user, january, reserva, "100");
    const ana = await userId("ana@example.com");

    const next = await nextContributions(db(), ana, addDays(january, 1));

    expect(next.get(reserva)).toEqual({
      amount: "100.00",
      day: 31,
      every: "month",
      date: dueDate(january.replace("01-31", "02-01"), 31),
      until: january.replace("01-31", "03-31"),
    });
    await db().execute(sql`UPDATE transactions SET series_open = true WHERE category_id = ${reserva}::uuid`);
    expect((await nextContributions(db(), ana, addDays(january, 1))).get(reserva)?.until).toBeNull();
  });

  it("sol197_a_conta_fixa_into_the_cofrinho_is_its_next_contribution_unless_a_series_comes_first", async () => {
    const { user, today, reserva, viagem } = await setup();
    const first = firstOf(today);
    const dueDay = notDueToday(today);
    const thisMonth = dueDate(first, dueDay);
    const nextDue = thisMonth > today ? thisMonth : dueDate(addMonths(first, 1), dueDay);
    await repeat(user, addMonths(first, 2), viagem, "40");
    const bill = { amount: "200", due_day: dueDay, category_id: viagem };
    createdId(await user.post("/api/bills", { ...bill, name: "Guardar" }));
    const lastMonth = addMonths(first, 5);
    createdId(
      await user.post("/api/bills", {
        ...bill,
        name: "Depois",
        category_id: reserva,
        last_month: lastMonth,
        installments: 6,
      }),
    );
    await repeat(user, addDays(today, 1), reserva, "100");
    const economia = await categoryId(user, "Economia");
    const casa = createdId(await user.post("/api/categories", { name: "Reforma", kind: "bill", parent_id: economia }));
    createdId(
      await user.post("/api/bills", {
        ...bill,
        name: "Casa",
        category_id: casa,
        last_month: lastMonth,
        installments: 6,
      }),
    );

    const cofrinhos = await list(user);

    expect(item(cofrinhos, "Viagem").next_contribution).toEqual({
      amount: "200.00",
      day: dueDay,
      every: "month",
      date: nextDue,
      until: null,
    });
    expect(item(cofrinhos, "Reserva").next_contribution).toMatchObject({ amount: "100.00", date: addDays(today, 1) });
    expect(item(cofrinhos, "Reforma").next_contribution).toEqual({
      amount: "200.00",
      day: dueDay,
      every: "month",
      date: nextDue,
      until: dueDate(lastMonth, dueDay),
    });
  });

  it("sol290_the_next_contribution_skips_a_month_paid_early_and_shows_a_scheduled_payment", async () => {
    const { user, today, viagem } = await setup();
    const dueDay = notDueToday(today);
    const thisMonth = dueDate(firstOf(today), dueDay);
    const early = thisMonth > today ? thisMonth : dueDate(addMonths(firstOf(today), 1), dueDay);
    const bill = { name: "Guardar", amount: "200", due_day: dueDay, category_id: viagem };
    const pay = `/api/bills/${createdId(await user.post("/api/bills", bill))}/pay?month=${early.slice(0, 7)}`;
    const next = async () => item(await list(user), "Viagem").next_contribution;

    createdId(await user.post(pay, { date: today }));
    expect(await next()).toMatchObject({ amount: "200.00", date: dueDate(addMonths(firstOf(early), 1), dueDay) });

    expect((await user.delete(pay)).status).toBe(204);
    createdId(await user.post(pay, { date: addDays(today, 1), amount: "150" }));
    expect(await next()).toEqual({
      amount: "150.00",
      day: dueDay,
      every: "month",
      date: addDays(today, 1),
      until: null,
    });
  });

  it("next_contributions_holds_only_the_users_cofrinho_series", async () => {
    const { user, reserva } = await setup();
    const first = firstOf(todaySaoPaulo());
    await repeat(user, first, reserva, "100");
    const gym = createdId(await user.post("/api/categories", { name: "Academia", kind: "bill" }));
    await repeat(user, first, gym, "90");
    const bia = await opened("bia@example.com", first);
    await repeat(bia, first, await categoryId(bia, "Economia"), "777");

    const next = await nextContributions(db(), await userId("ana@example.com"), todaySaoPaulo());

    expect([...next.keys()]).toEqual([reserva]);
  });

  it("economia_movements_include_its_childrens_with_their_category", async () => {
    const { user, today, reserva, viagem } = await setup();
    const economia = await categoryId(user, "Economia");
    await deposit(user, economia, today, "10");
    await deposit(user, reserva, today, "500");
    await deposit(user, viagem, today, "7");
    await withdraw(user, reserva, { date: today, amount: "200" });

    const { status, body } = await user.get(`${COFRINHOS}/${economia}/movements`);
    const parent = await user.list(`${COFRINHOS}/${economia}/movements`);
    const child = await user.list(`${COFRINHOS}/${reserva}/movements`);

    expect(status, JSON.stringify(body)).toBe(200);
    const rows = (entries: Row[]) => entries.map((entry) => [(entry.category as Row).name, entry.amount]);
    expect(rows(parent)).toEqual([
      ["Resgate", "200.00"],
      ["Viagem", "7.00"],
      ["Reserva", "500.00"],
      ["Economia", "10.00"],
    ]);
    expect(parent[1]?.category).toMatchObject({ id: viagem });
    expect(parent[0]?.cofrinho_id).toBe(reserva);
    expect(rows(child)).toEqual([
      ["Resgate", "200.00"],
      ["Reserva", "500.00"],
    ]);
  });

  it("the_movements_of_an_active_cofrinho_stay_editable", async () => {
    const { user, today, reserva } = await setup();
    const saved = await deposit(user, reserva, today, "300");
    const { body: resgate } = await withdraw(user, reserva, { date: today, amount: "100" });

    for (const entry of [resgate, saved]) {
      const noted = await user.patch(uri(entry), { note: "ok" });
      expect(noted.status, JSON.stringify(noted.body)).toBe(200);
      expect((await user.delete(uri(entry))).status).toBe(204);
    }
  });

  it("another_users_deleted_cofrinho_is_out_of_reach_and_a_period_wipe_still_clears_it", async () => {
    const { user, today, reserva } = await setup();
    const saved = await deposit(user, reserva, today, "3000");
    const resgate = createdId(await withdraw(user, reserva, { date: today, amount: "3000" }));
    await archive(reserva);
    const bia = await opened("bia@example.com", firstOf(today));

    for (const id of [String(saved.id), resgate]) {
      const path = `${TRANSACTIONS}/${id}`;
      expect((await bia.delete(path)).status).toBe(404);
      expect((await bia.patch(path, { note: "x" })).status).toBe(404);
    }
    const own = await deposit(bia, await categoryId(bia, "Economia"), today, "10");
    expect((await bia.patch(uri(own), { note: "x" })).status).toBe(200);
    expect((await bia.delete(uri(own))).status).toBe(204);
    expect(await wipe(user, today.slice(0, 7))).toBe(2);
  });

  it("an_open_series_whose_newest_member_the_delete_erases_gets_no_new_members", async () => {
    const { user, today, viagem } = await setup();
    const market = await categoryId(user, "Mercado");
    const fixo = await created(user, {
      date: today,
      amount: "30",
      kind: "daily",
      category_id: market,
      open_ended: true,
    });
    // Two members behind the horizon, as once the clock moves, the newest in the cofrinho; no open series lands in a
    // cofrinho through the API today, so SQL puts it there.
    const { rows } = await db().execute<{ user_id: string }>(sql`
      DELETE FROM transactions
      WHERE series_id = ${String((fixo.series as Row).id)}::uuid AND date > ${today}::date + interval '1 month'
      RETURNING user_id`);
    const ana = String(rows[0]?.user_id);
    await db().execute(sql`
      UPDATE transactions SET kind = 'bill', category_id = ${viagem}::uuid
      WHERE user_id = ${ana}::uuid AND date > ${today}::date`);
    const erase = await db().$client.connect();
    await erase.query("BEGIN");
    await erase.query("SELECT pg_advisory_xact_lock(hashtextextended('entries:' || $1::text, 0))", [ana]);
    await erase.query("DELETE FROM transactions WHERE category_id = $1::uuid", [viagem]);
    await erase.query("UPDATE categories SET archived_at = now() WHERE id = $1::uuid", [viagem]);

    const read = await behind(erase, 1, amounts(user, today.slice(0, 7)));

    expect(read).toEqual(["30.00"]);
    const { rows: left } = await db().execute<{ total: number }>(
      sql`SELECT count(*)::int AS total FROM transactions WHERE category_id = ${viagem}::uuid`,
    );
    expect([left[0]?.total, await count(user, "all")]).toEqual([0, 1]);
  });

  it("a_finished_parcelada_on_the_cofrinho_still_blocks_the_delete", async () => {
    const { user, today, reserva } = await setup();
    const current = firstOf(today);
    createdId(
      await user.post("/api/bills", {
        name: "Guardar",
        amount: "200",
        due_day: notDueToday(today),
        category_id: reserva,
        installments: 2,
        last_month: addMonths(current, 1),
      }),
    );
    await db().execute(sql`UPDATE recurring_bills SET last_month = ${addMonths(current, -1)}::date`);

    expectSlug(await user.delete(`/api/categories/${reserva}`), "cofrinho-has-bill");
  });

  it("d58_a_repeat_counts_only_its_members_up_to_today", async () => {
    const { user, today, reserva, viagem } = await setup();
    await openAt(user, "0", addMonths(firstOf(today), -1));
    for (const [date, id, amount] of [
      [shiftMonths(today, -1), reserva, "500"],
      [today, viagem, "50"],
    ] as const) {
      await created(user, { date, amount, kind: "bill", category_id: id, repeat_months: 12 });
    }

    const cofrinhos = await list(user);

    const viagemItem = item(cofrinhos, "Viagem");
    expect([
      item(cofrinhos, "Reserva").balance,
      viagemItem.balance,
      viagemItem.done,
      viagemItem.progress_pct,
      cofrinhos.total_saved,
    ]).toEqual(["1000.00", "50.00", false, "50.0", "1050.00"]);
    expectSlug(await withdraw(user, viagem, { date: today, amount: "50.01" }), "insufficient-cofrinho");
    createdId(await withdraw(user, viagem, { date: today, amount: "50" }));
  });

  it("d58_nao_paguei_on_the_conta_fixa_that_filled_the_cofrinho_waits_for_its_resgate", async () => {
    const { user, today, viagem } = await setup();
    const bill = createdId(
      await user.post("/api/bills", {
        name: "Guardar",
        amount: "200",
        due_day: notDueToday(today),
        category_id: viagem,
      }),
    );
    const pay = `/api/bills/${bill}/pay`;
    createdId(await user.post(pay, { date: today }));
    const resgate = createdId(await withdraw(user, viagem, { date: today, amount: "200" }));
    const unpay = `${pay}?month=${today.slice(0, 7)}`;

    expectSlug(await user.delete(unpay), "insufficient-cofrinho");
    expect(await count(user, "all")).toBe(2);
    expect((await user.delete(`${TRANSACTIONS}/${resgate}`)).status).toBe(204);
    expect((await user.delete(unpay)).status).toBe(204);
  });

  it("d58_a_backdated_resgate_before_the_deposit_is_refused", async () => {
    const { user, today, reserva } = await setup();
    const lastMonth = addMonths(firstOf(today), -1);
    await openAt(user, "0", lastMonth);
    await deposit(user, reserva, today, "500");

    expectSlug(await withdraw(user, reserva, { date: lastMonth, amount: "300" }), "insufficient-cofrinho");
    expect(await count(user, "all")).toBe(1);
  });

  it("saved_this_month_starts_at_the_opening_date_like_the_months_guardado", async () => {
    const { user, today, reserva } = await setup();
    const lastMonth = addMonths(firstOf(today), -1);
    await openAt(user, "0", lastMonth);
    await deposit(user, reserva, lastMonth, "300");
    expect((await user.patch("/api/settings", { opening_date: `${lastMonth.slice(0, 8)}02` })).status).toBe(200);

    const { body: cofrinhos } = await user.get(`${COFRINHOS}?month=${lastMonth.slice(0, 7)}`);
    const { body: month } = await user.get(`/api/months/${lastMonth.slice(0, 7)}`);

    expect(month.savings).toMatchObject({ saved: "0.00" });
    expect(cofrinhos.saved_this_month).toBe("0.00");
  });

  it("d58_a_cofrinho_negative_from_old_data_still_takes_deposits_and_fixes", async () => {
    const { user, today, reserva } = await setup();
    await deposit(user, reserva, today, "500");
    const resgate = createdId(await withdraw(user, reserva, { date: today, amount: "500" }));
    await db().execute(sql`UPDATE transactions SET amount = 900 WHERE id = ${resgate}::uuid`);
    const bia = await opened("bia@example.com", firstOf(today));
    const biaEconomia = await categoryId(bia, "Economia");
    await deposit(bia, biaEconomia, today, "10");
    expect(await balanceOf(user, "Reserva")).toBe("-400.00");

    expectSlug(await withdraw(user, reserva, { date: today, amount: "1" }), "insufficient-cofrinho");
    await deposit(user, reserva, today, "100");
    createdId(await withdraw(bia, biaEconomia, { date: today, amount: "10" }));
    expect((await user.delete(`${TRANSACTIONS}/${resgate}`)).status).toBe(204);
    expect(await balanceOf(user, "Reserva")).toBe("600.00");
    expect(await count(bia, "all")).toBe(2);
  });

  it("d58_turning_a_spent_deposit_into_a_conta_fixa_elsewhere_changes_nothing", async () => {
    const { user, today, reserva } = await setup();
    const saved = await deposit(user, reserva, today, "500");
    createdId(await withdraw(user, reserva, { date: today, amount: "500" }));
    const aluguel = await categoryId(user, "Aluguel");

    const refused = await user.post(`/api/bills?transaction_id=${String(saved.id)}`, {
      name: "Aluguel",
      amount: "500",
      due_day: notDueToday(today),
      category_id: aluguel,
    });

    expectSlug(refused, "insufficient-cofrinho");
    expect(await count(user, "all")).toBe(2);
    expect(await balanceOf(user, "Reserva")).toBe("0.00");
  });

  it("d58_days_never_counts_another_users_cofrinho", async () => {
    const { user, today, reserva } = await setup();
    await deposit(user, reserva, today, "100");
    const first = firstOf(today);
    const bia = await opened("bia@example.com", first);
    const biaEconomia = await categoryId(bia, "Economia");
    await deposit(bia, biaEconomia, today, "10");
    const resgate = createdId(await withdraw(bia, biaEconomia, { date: today, amount: "10" }));
    await db().execute(sql`UPDATE transactions SET amount = 900 WHERE id = ${resgate}::uuid`);

    const days = await cofrinhoDays(db(), await userId("ana@example.com"), first, today);

    expect(days).toEqual([{ cofrinho: reserva, date: today, amount: "100.00" }]);
  });

  it("sol290_a_scheduled_cofrinho_payment_can_be_edited_and_never_leaves_a_resgate_uncovered", async () => {
    const { user, today, viagem } = await setup();
    const tomorrow = addDays(today, 1);
    const bill = { name: "Guardar", amount: "200", due_day: 28, variable: true, category_id: viagem };
    const pay = `/api/bills/${createdId(await user.post("/api/bills", bill))}/pay?month=${today.slice(0, 7)}`;
    const paid = `${TRANSACTIONS}/${createdId(await user.post(pay, { date: today }))}`;
    const month = today.slice(0, 7);

    const scheduled = await user.patch(paid, { date: tomorrow, bill_month: month });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(200);
    expect(await balanceOf(user, "Viagem")).toBe("0.00");
    expect((await user.patch(paid, { note: "guardado" })).body).toMatchObject({ date: tomorrow, bill_month: month });

    expect((await user.patch(paid, { date: today, bill_month: month })).status).toBe(200);
    createdId(await withdraw(user, viagem, { date: today, amount: "200" }));
    expectSlug(await user.patch(paid, { date: tomorrow, bill_month: month }), "insufficient-cofrinho");
    expect(await balanceOf(user, "Viagem")).toBe("0.00");
  });

  it("solm86_a_guardar_is_dated_today_or_earlier", async () => {
    const { user, today, reserva } = await setup();
    const tomorrow = addDays(today, 1);
    const saved = await deposit(user, reserva, today, "100");

    expectSlug(
      await user.post(TRANSACTIONS, { date: tomorrow, amount: "50", kind: "bill", category_id: reserva }),
      "future-guardar",
    );
    expectSlug(await user.patch(uri(saved), { date: tomorrow }), "future-guardar");
    expect(await count(user, "all")).toBe(1);
    expect(await balanceOf(user, "Reserva")).toBe("100.00");
  });
});
