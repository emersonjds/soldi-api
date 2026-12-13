import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { expect } from "vitest";

import { type Session, useApp } from "../../../../../test/harness.ts";
import { Money } from "../../../../shared/money/money.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";

export type Row = Record<string, unknown>;

export const TRANSACTIONS = "/api/transactions";
export const CEILING = 50_000;

export const slug = (problem: Row): string => String(problem.type).replace("urn:soldi:error:", "");

export const firstField = (problem: Row): unknown => (problem.errors as Row[] | undefined)?.[0]?.field;

export const firstError = (problem: Row): unknown => (problem.errors as Row[] | undefined)?.[0];

export const uri = (entry: Row): string => `${TRANSACTIONS}/${String(entry.id)}`;

export const following = (entry: Row): string => `${uri(entry)}?scope=following`;

export const all = (entry: Row): string => `${uri(entry)}?scope=all`;

/** The entry's `[position, total]` in its series. */
export const place = (entry: Row): [unknown, unknown] => {
  const series = entry.series as Row;
  return [series.position, series.total];
};

export const seriesId = (entry: Row): string => String((entry.series as Row | null)?.id);

export const fieldOf = (entries: Row[], field: string): unknown[] => entries.map((entry) => entry[field]);

export const amountSum = (entries: Row[]): string =>
  entries.reduce((sum, entry) => sum.plus(String(entry.amount)), new Money(0)).toFixed(2);

export const expectRanked = (entries: Row[], total: number) => {
  expect(entries.map(place)).toEqual(entries.map((_entry, index) => [index + 1, total]));
};

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const monthsFrom = (first: string, total: number): string[] =>
  Array.from({ length: total }, (_slot, index) =>
    new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)) - 1 + index, 1)).toISOString().slice(0, 7),
  );

export const daysFrom = (first: string, total: number, day: string): string[] =>
  monthsFrom(first, total).map((value) => `${value}-${day}`);

export const thisMonth = (): string => todaySaoPaulo().slice(0, 7);

/** The month `months` after today's, as `YYYY-MM`. */
export const monthsAhead = (months: number): string => monthsFrom(thisMonth(), months + 1).at(-1) ?? "";

/** The last day of the forecast horizon: the month eleven months after today's. */
export const horizonEnd = (): string => addDays(`${monthsAhead(12)}-01`, -1);

export const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export const useTransactions = () => {
  const harness = useApp();
  const { db, anotherUser } = harness;

  const categoryId = async (user: Session, name: string): Promise<string> => {
    const found = (await user.list("/api/categories?include_system=true")).find((category) => category.name === name);
    if (found === undefined) throw new Error(`no category ${name}`);
    return String(found.id);
  };

  const openAt = async (user: Session, balance: string, date: string) => {
    const { status, body } = await user.patch("/api/settings", { opening_balance: balance, opening_date: date });
    expect(status, JSON.stringify(body)).toBe(200);
  };

  const opened = async (email: string, date = "2026-10-01"): Promise<Session> => {
    const user = await anotherUser(email);
    await openAt(user, "0", date);
    return user;
  };

  const created = async (user: Session, body: Row): Promise<Row> => {
    const { status, body: entry } = await user.post(TRANSACTIONS, body);
    expect(status, JSON.stringify(entry)).toBe(201);
    return entry;
  };

  const spend = async (user: Session, date: string, amount: string, category: string): Promise<Row> =>
    created(user, { date, amount, kind: "daily", category_id: await categoryId(user, category) });

  const repeat = async (user: Session, date: string, amount: string, total: number, every = "month"): Promise<Row> =>
    created(user, {
      date,
      amount,
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      repeat_months: total,
      ...(every === "month" ? {} : { repeat_every: every }),
    });

  const parcelas = async (user: Session, amount: string, total: number): Promise<Row> =>
    created(user, {
      date: "2027-01-31",
      amount,
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      installments: total,
    });

  const fixoBody = (kind: string, category: string, extra: Row = {}): Row => ({
    date: todaySaoPaulo(),
    amount: "30",
    kind,
    category_id: category,
    open_ended: true,
    ...extra,
  });

  const fixo = async (user: Session, kind: string, category: string, extra: Row = {}): Promise<Row> =>
    created(user, fixoBody(kind, await categoryId(user, category), extra));

  const month = (user: Session, value: string): Promise<Row[]> => user.list(`${TRANSACTIONS}?month=${value}`);

  const only = async (user: Session, value: string): Promise<Row> => {
    const entries = await month(user, value);
    expect(entries, value).toHaveLength(1);
    return entries[0] as Row;
  };

  const run = async (user: Session, first: string, total: number): Promise<Row[]> => {
    const entries: Row[] = [];
    for (const value of monthsFrom(first, total)) entries.push(await only(user, value));
    return entries;
  };

  const entriesFrom = async (user: Session, first: string, total: number): Promise<Row[]> => {
    const entries: Row[] = [];
    for (const value of monthsFrom(first, total)) entries.push(...(await month(user, value)));
    return entries.sort((left, right) => String(left.date).localeCompare(String(right.date)));
  };

  const expectEmpty = async (user: Session, first: string, total: number) => {
    for (const value of monthsFrom(first, total)) expect(await month(user, value), value).toEqual([]);
  };

  /** `position` is 1-based. */
  const member = async (user: Session, series: Row, position: number): Promise<Row> => {
    const found = (await month(user, monthsAhead(position - 1))).find((entry) => seriesId(entry) === seriesId(series));
    if (found === undefined) throw new Error(`no member ${position}`);
    return found;
  };

  const count = async (user: Session, period: string): Promise<unknown> => {
    const { status, body } = await user.get(`${TRANSACTIONS}/count?period=${period}`);
    expect(status, JSON.stringify(body)).toBe(200);
    return body.count;
  };

  const wipe = async (user: Session, period: string): Promise<unknown> => {
    const { status, body } = await user.delete(`${TRANSACTIONS}?period=${period}`);
    expect(status, JSON.stringify(body)).toBe(200);
    return body.deleted;
  };

  const insertedId = async (statement: ReturnType<typeof sql>): Promise<string> => {
    const { rows } = await db().execute<{ id: string }>(statement);
    return String(rows[0]?.id);
  };

  const insertCard = (cardsCategoryId: string, name: string): Promise<string> =>
    insertedId(sql`
      INSERT INTO recurring_bills (user_id, category_id, name, due_day, closing_day)
      SELECT user_id, id, ${name}, 10, 3 FROM categories WHERE id = ${cardsCategoryId}::uuid RETURNING id`);

  /** As `DELETE /api/bills/{id}` does for a card with entries. */
  const archiveCard = async (cardId: string) => {
    await db().execute(sql`UPDATE recurring_bills SET archived_at = now() WHERE id = ${cardId}::uuid`);
  };

  const insertBill = (billCategoryId: string, name: string): Promise<string> =>
    insertedId(sql`
      INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, active_since, auto_paid_through)
      SELECT user_id, id, ${name}, 100, 5, ${todaySaoPaulo()}::date, ${todaySaoPaulo()}::date - 1
      FROM categories WHERE id = ${billCategoryId}::uuid RETURNING id`);

  /** As `POST /api/bills/{id}/pay` writes it. */
  const insertPayment = (billId: string, date: string, amount: string): Promise<string> =>
    insertedId(sql`
      INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id)
      SELECT user_id, ${date}::date, ${amount}::numeric, 'bill', category_id, id
      FROM recurring_bills WHERE id = ${billId}::uuid RETURNING id`);

  const withdraw = async (user: Session, cofrinhoId: string, date: string, amount: string): Promise<string> => {
    const { status, body } = await user.post(`/api/cofrinhos/${cofrinhoId}/withdraw`, { date, amount });
    expect(status, JSON.stringify(body)).toBe(201);
    return String(body.id);
  };

  const balanceOf = async (cofrinhoId: string): Promise<string> => {
    const { rows } = await db().execute<{ balance: string }>(sql`
      SELECT COALESCE(SUM(CASE WHEN category_id = ${cofrinhoId}::uuid THEN amount ELSE -amount END), 0)::numeric(12,2)::text
        AS balance
      FROM transactions WHERE category_id = ${cofrinhoId}::uuid OR cofrinho_id = ${cofrinhoId}::uuid`);
    return String(rows[0]?.balance);
  };

  const createReserva = async (user: Session, goal: Row = { target: "1000" }, name = "Reserva"): Promise<string> => {
    const economia = await categoryId(user, "Economia");
    const { status, body } = await user.post("/api/categories", { name, kind: "bill", parent_id: economia, ...goal });
    expect(status, JSON.stringify(body)).toBe(201);
    return String(body.id);
  };

  const deposit = (user: Session, cofrinhoId: string, date: string, amount: string): Promise<Row> =>
    created(user, { date, amount, kind: "bill", category_id: cofrinhoId });

  /** The copies stand outside any series. */
  const fillTo = async (user: Session, entry: Row, total: number) => {
    const held = Number(await count(user, "all"));
    await db().execute(sql`
      INSERT INTO transactions (user_id, date, amount, kind, category_id)
      SELECT user_id, date, amount, kind, category_id
      FROM transactions, generate_series(1, ${total - held}) WHERE id = ${String(entry.id)}::uuid`);
  };

  const members = async (series: Row, open = false): Promise<number> => {
    const { rows } = await db().execute<{ total: number }>(sql`
      SELECT count(*)::int AS total FROM transactions
      WHERE series_id = ${seriesId(series)}::uuid AND (series_open OR NOT ${open})`);
    return Number(rows[0]?.total);
  };

  const memberDates = async (series: Row): Promise<string[]> => {
    const { rows } = await db().execute<{ date: string }>(sql`
      SELECT date::text AS date FROM transactions WHERE series_id = ${seriesId(series)}::uuid ORDER BY date`);
    return rows.map((row) => row.date);
  };

  /** As if the series was written long ago. */
  const trim = async (series: Row) => {
    await db().execute(sql`
      DELETE FROM transactions WHERE series_id = ${seriesId(series)}::uuid
        AND date > ${todaySaoPaulo()}::date + interval '1 month'`);
  };

  const lockWaiters = async (): Promise<number> => {
    const { rows } = await db().execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    return rows[0]?.waiting ?? 0;
  };

  const waiting = async (waiters: number): Promise<void> => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      if ((await lockWaiters()) >= waiters) return;
      await sleep(10);
    }
    throw new Error(`fewer than ${waiters} requests waited on a lock`);
  };

  const commit = async (client: PoolClient) => {
    await client.query("COMMIT");
    client.release();
  };

  const holding = async (statement: string, values: unknown[]): Promise<PoolClient> => {
    const client = await db().$client.connect();
    await client.query("BEGIN");
    await client.query(statement, values);
    return client;
  };

  const hold = (...entries: Row[]): Promise<PoolClient> =>
    holding("SELECT 1 FROM transactions WHERE id = ANY($1::uuid[]) FOR UPDATE", [entries.map((entry) => entry.id)]);

  /** As `lockSeries` takes it. */
  const holdSeries = (series: Row): Promise<PoolClient> =>
    holding("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [seriesId(series)]);

  const releaseWhenWaiting = async (client: PoolClient, waiters: number): Promise<void> => {
    try {
      await waiting(waiters);
    } finally {
      await commit(client);
    }
  };

  /** Runs `request` until it ends or `waiters` connections wait on a lock, then commits `lock`. */
  const behind = async <Result>(lock: PoolClient, waiters: number, request: Promise<Result>): Promise<Result> => {
    let settled = false;
    request.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    // Under vitest's 5 s test timeout, so the lock is released and this error is what the test reports.
    const deadline = Date.now() + 4000;
    try {
      while (!settled && (await lockWaiters()) < waiters) {
        if (Date.now() > deadline) throw new Error(`behind: fewer than ${waiters} connections waited on a lock in 4 s`);
        await sleep(10);
      }
    } finally {
      await commit(lock);
    }
    return request;
  };

  return {
    ...harness,
    categoryId,
    openAt,
    opened,
    created,
    spend,
    repeat,
    parcelas,
    fixoBody,
    fixo,
    month,
    only,
    run,
    entriesFrom,
    expectEmpty,
    member,
    count,
    wipe,
    insertCard,
    archiveCard,
    insertBill,
    insertPayment,
    withdraw,
    balanceOf,
    createReserva,
    deposit,
    fillTo,
    members,
    memberDates,
    trim,
    waiting,
    commit,
    holding,
    hold,
    holdSeries,
    releaseWhenWaiting,
    behind,
  };
};
