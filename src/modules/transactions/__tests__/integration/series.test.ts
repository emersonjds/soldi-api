import { sql } from "drizzle-orm";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";

import type { Session } from "../../../../../test/harness.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";
import {
  addDays,
  all,
  amountSum,
  CEILING,
  daysBetween,
  daysFrom,
  expectRanked,
  fieldOf,
  firstError,
  firstField,
  following,
  horizonEnd,
  monthsAhead,
  place,
  type Row,
  seriesId,
  slug,
  TRANSACTIONS,
  thisMonth,
  uri,
  useTransactions,
} from "./helpers.ts";

const {
  db,
  anotherUser,
  categoryId,
  opened,
  created,
  spend,
  repeat,
  parcelas,
  fixo,
  fillTo,
  month,
  only,
  run,
  entriesFrom,
  expectEmpty,
  member,
  insertCard,
  archiveCard,
  insertBill,
  insertPayment,
  withdraw,
  members,
  memberDates,
  trim,
  waiting,
  hold,
  holdSeries,
  releaseWhenWaiting,
  behind,
  count,
  wipe,
} = useTransactions();

const beforeMarch = async (write: () => Promise<void>) => {
  await db().execute(sql`ALTER TABLE transactions ADD CONSTRAINT before_march CHECK (date < '2027-03-01')`);
  try {
    await write();
  } finally {
    await db().execute(sql`ALTER TABLE transactions DROP CONSTRAINT before_march`);
  }
};

const ok = ({ status, body }: { status: number; body: Row }): Row => {
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

const weekly = (dates: string[]): boolean =>
  dates.every((date, index) => index === 0 || daysBetween(dates[index - 1] ?? "", date) === 7);

describe("series create", () => {
  it("r1_r2_r7_twelve_months_write_twelve_exact_entries_on_clamped_dates", async () => {
    const user = await opened("ana@example.com");

    const first = await repeat(user, "2027-01-31", "1234.57", 12);

    expect(place(first)).toEqual([1, 12]);
    expect((first.series as Row).last_date).toBe("2027-12-31");
    expect(((await only(user, "2027-03")).series as Row).last_date).toBe("2027-12-31");
    expect([first.amount, first.date]).toEqual(["1234.57", "2027-01-31"]);
    for (const [value, date] of [
      ["2027-01", "2027-01-31"],
      ["2027-02", "2027-02-28"],
      ["2027-03", "2027-03-31"],
      ["2027-04", "2027-04-30"],
      ["2027-12", "2027-12-31"],
    ] as const) {
      const entry = await only(user, value);
      expect([entry.date, entry.amount, (entry.category as Row).name, seriesId(entry)]).toEqual([
        date,
        "1234.57",
        "Mercado",
        seriesId(first),
      ]);
    }
    expect(place(await only(user, "2027-03"))).toEqual([3, 12]);
    expect(place(await only(user, "2027-12"))).toEqual([12, 12]);
    expect(await month(user, "2028-01")).toEqual([]);
    expect(await run(user, "2027-01", 12)).toHaveLength(12);
  });

  it("r3_copies_leave_the_originals_month_as_a_single_entry_would", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    await spend(ana, "2026-11-05", "50", "Mercado");
    await repeat(bia, "2026-11-05", "50", 6);

    const alone = await ana.get("/api/months/2026-11");
    const repeated = await bia.get("/api/months/2026-11");

    expect(alone.status, JSON.stringify(alone.body)).toBe(200);
    expect(alone.body).toEqual(repeated.body);
    expect(place(await only(bia, "2027-04"))).toEqual([6, 6]);
    expect((await only(ana, "2026-11")).series).toBeNull();
  });

  it("r9_ten_parcelas_of_1000_01_write_ten_entries_summing_the_total", async () => {
    const user = await opened("ana@example.com");

    const first = await parcelas(user, "1000.01", 10);

    expect([first.amount, place(first)]).toEqual(["100.00", [1, 10]]);
    const february = await only(user, "2027-02");
    expect([february.date, february.amount]).toEqual(["2027-02-28", "100.00"]);
    const october = await only(user, "2027-10");
    expect([october.date, october.amount, place(october)]).toEqual(["2027-10-31", "100.01", [10, 10]]);
    expect(amountSum(await run(user, "2027-01", 10))).toBe("1000.01");
    expect(await month(user, "2027-11")).toEqual([]);
  });

  it("r9_six_cents_in_four_parcelas_leave_the_remainder_on_the_last", async () => {
    const user = await opened("ana@example.com");
    await created(user, {
      date: "2026-11-05",
      amount: "0.06",
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      installments: 4,
    });

    expect(fieldOf(await run(user, "2026-11", 4), "amount")).toEqual(["0.01", "0.01", "0.01", "0.03"]);
  });

  it("sol60_a_series_reaching_past_2100_is_refused_and_writes_nothing", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    for (const field of ["repeat_months", "installments"]) {
      const { status, body: problem } = await user.post(TRANSACTIONS, {
        date: "2100-06-05",
        amount: "120",
        kind: "daily",
        category_id: market,
        [field]: 12,
      });
      expect(status, `${field}: ${JSON.stringify(problem)}`).toBe(422);
      expect(firstError(problem)).toEqual({ field: "date", message: "must keep every entry up to 2100" });
    }
    await expectEmpty(user, "2100-06", 7);

    const alone = await spend(user, "2100-06-05", "10", "Mercado");
    const { status, body: problem } = await user.patch(uri(alone), { repeat_months: 12 });
    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstField(problem)).toBe("date");
    expect((await only(user, "2100-06")).series).toBeNull();
    await expectEmpty(user, "2100-07", 6);
  });

  it("a_failing_copy_leaves_no_entry_at_all", async () => {
    const user = await opened("ana@example.com");
    const market = await categoryId(user, "Mercado");

    await beforeMarch(async () => {
      const { status, body: problem } = await user.post(TRANSACTIONS, {
        date: "2026-11-05",
        amount: "10",
        kind: "daily",
        category_id: market,
        repeat_months: 12,
      });
      expect(status).toBe(422);
      expect([slug(problem), firstError(problem)]).toEqual([
        "validation",
        { field: "before_march", message: "value is not allowed" },
      ]);
    });
    expect(await month(user, "2026-11")).toEqual([]);
    expect(await month(user, "2027-02")).toEqual([]);
  });

  it("sol118_a_purchase_from_parcela_4_of_10_writes_seven_parcelas", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    await repeat(bia, "2026-11-05", "10", 3);
    const fromParcela = async (first: number) =>
      created(ana, {
        date: "2026-11-05",
        amount: "1000.01",
        kind: "daily",
        category_id: await categoryId(ana, "Mercado"),
        installments: 10,
        first_installment: first,
      });

    const fourth = await fromParcela(4);

    expect([place(fourth), fourth.amount]).toEqual([[4, 10], "100.00"]);
    const entries = await run(ana, "2026-11", 7);
    expect(fieldOf(entries, "amount")).toEqual([...Array<string>(6).fill("100.00"), "100.01"]);
    expect(entries.map(place)).toEqual([4, 5, 6, 7, 8, 9, 10].map((position) => [position, 10]));
    expect(amountSum(entries)).toBe("700.01");
    await expectEmpty(ana, "2027-06", 1);
    expect(place(await only(bia, "2027-01"))).toEqual([3, 3]);
    expect(place(await fromParcela(10))).toEqual([10, 10]);
  });

  it("sol118_a_resize_counts_the_parcelas_paid_before", async () => {
    const user = await opened("ana@example.com");
    const first = await created(user, {
      date: "2026-11-05",
      amount: "1000.01",
      kind: "daily",
      category_id: await categoryId(user, "Mercado"),
      installments: 10,
      first_installment: 4,
    });

    const shrunk = ok(await user.patch(uri(first), { repeat_months: 8 }));

    expect(place(shrunk)).toEqual([4, 8]);
    expect((await run(user, "2026-11", 5)).map(place)).toEqual([4, 5, 6, 7, 8].map((position) => [position, 8]));
    await expectEmpty(user, "2027-04", 3);
    ok(await user.patch(uri(first), { repeat_months: 10 }));
    expect(place(await only(user, "2027-05"))).toEqual([10, 10]);
    await expectEmpty(user, "2027-06", 1);
  });
});

describe("series scope", () => {
  it("r6_following_keeps_parcela_amounts_unless_the_amount_changes", async () => {
    const user = await opened("ana@example.com");
    const first = await parcelas(user, "1000.01", 10);

    ok(await user.patch(following(first), { note: "sofá" }));

    const tenth = await only(user, "2027-10");
    expect([tenth.amount, tenth.note]).toEqual(["100.01", "sofá"]);
    expect(amountSum(await run(user, "2027-01", 10))).toBe("1000.01");

    ok(await user.patch(following(first), { amount: "150.00" }));

    expect(fieldOf(await run(user, "2027-01", 10), "amount")).toEqual(Array(10).fill("150.00"));
  });

  it("delete_following_on_parcelas_removes_parcelas_k_to_n", async () => {
    const user = await opened("ana@example.com");
    await parcelas(user, "1000.01", 10);
    const seventh = await only(user, "2027-07");

    expect((await user.delete(following(seventh))).status).toBe(204);

    await expectEmpty(user, "2027-07", 4);
    expect(place(await only(user, "2027-06"))).toEqual([6, 6]);
  });

  it("r6_m1_this_keeps_the_series_and_following_rewrites_later_members_and_their_day", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 4);
    const second = await only(user, "2026-12");
    const third = await only(user, "2027-01");

    const alone = ok(await user.patch(`${uri(third)}?scope=this`, { amount: "120" }));
    expect([alone.amount, place(alone)]).toEqual(["120.00", [3, 4]]);
    expect((await only(user, "2027-02")).amount).toBe("99.90");

    const food = await categoryId(user, "Comer fora");
    const edited = ok(
      await user.patch(following(second), { amount: "109.90", note: "nova", category_id: food, date: "2026-12-10" }),
    );

    expect([edited.date, edited.amount, place(edited)]).toEqual(["2026-12-10", "109.90", [2, 4]]);
    for (const [value, date] of [
      ["2027-01", "2027-01-10"],
      ["2027-02", "2027-02-10"],
    ]) {
      const later = await only(user, value ?? "");
      expect([later.date, later.amount, later.note, (later.category as Row).name]).toEqual([
        date,
        "109.90",
        "nova",
        "Comer fora",
      ]);
    }
    const first = await only(user, "2026-11");
    expect([first.amount, (first.category as Row).name]).toEqual(["99.90", "Mercado"]);
    expect((await user.patch(`${uri(second)}?scope=every`, {})).status).toBe(400);
  });

  it("delete_following_removes_this_and_later_members_only", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 4);
    const third = await only(user, "2027-01");

    expect((await user.delete(following(third))).status).toBe(204);

    await expectEmpty(user, "2027-01", 2);
    expect(place(await only(user, "2026-11"))).toEqual([1, 2]);
    expect(place(await only(user, "2026-12"))).toEqual([2, 2]);
    expect((await user.delete(uri(first))).status).toBe(204);
    expect(place(await only(user, "2026-12"))).toEqual([1, 1]);
  });

  it("another_users_series_member_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = await repeat(ana, "2026-11-05", "10", 3);

    expect((await bia.patch(following(first), { amount: "1" })).status).toBe(404);
    expect((await bia.patch(uri(first), { repeat_months: 2 })).status).toBe(404);
    expect((await bia.delete(following(first))).status).toBe(404);
    const third = await only(ana, "2027-01");
    expect([place(third), third.amount]).toEqual([[3, 3], "10.00"]);
  });

  it("members_on_the_same_date_keep_distinct_positions", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 3);
    const second = await only(user, "2026-12");

    ok(await user.patch(`${uri(second)}?scope=this`, { date: "2026-11-05" }));

    const places = (await month(user, "2026-11")).map(place).sort();
    expect(places).toEqual([
      [1, 3],
      [2, 3],
    ]);
  });

  it("repeat_months_on_patch_turns_a_standalone_entry_into_the_first_member", async () => {
    const user = await opened("ana@example.com");
    const alone = await spend(user, "2026-11-30", "10", "Mercado");

    const repeated = ok(await user.patch(uri(alone), { repeat_months: 3 }));

    expect(place(repeated)).toEqual([1, 3]);
    expect((await only(user, "2026-12")).date).toBe("2026-12-30");
    expect(place(await only(user, "2027-01"))).toEqual([3, 3]);
    for (const [entry, after] of [
      [alone, [1, 2]],
      [await only(user, "2026-12"), [2, 2]],
    ] as const) {
      expect(place(ok(await user.patch(uri(entry), { repeat_months: 2 })))).toEqual(after);
    }
    expect(await month(user, "2027-01")).toEqual([]);
    const { status, body: problem } = await user.patch(uri(await spend(user, "2026-11-01", "5", "Mercado")), {
      repeat_months: 61,
    });
    expect(status).toBe(422);
    expect(firstField(problem)).toBe("repeat_months");
  });

  it("r3_r4_bill_payments_and_resgates_do_not_repeat_but_deposits_do", async () => {
    const user = await opened("ana@example.com");
    const bill = await insertBill(await categoryId(user, "Aluguel"), "Aluguel");
    const payment = await insertPayment(bill, "2026-11-05", "1500");
    const economia = await categoryId(user, "Economia");
    const deposit = await created(user, { date: "2026-11-01", amount: "100", kind: "bill", category_id: economia });
    const resgate = await withdraw(user, economia, "2026-11-02", "50");

    for (const [id, expected] of [
      [payment, "repeat-not-allowed-on-bill-payment"],
      [resgate, "repeat-not-allowed-on-cofrinho-withdrawal"],
    ] as const) {
      const { status, body: problem } = await user.patch(`${TRANSACTIONS}/${id}`, { repeat_months: 2 });
      expect(status, expected).toBe(422);
      expect(slug(problem)).toBe(expected);
    }
    expect(place(ok(await user.patch(uri(deposit), { repeat_months: 12 })))).toEqual([1, 12]);
  });

  it("two_concurrent_repeats_of_one_entry_make_one_series", async () => {
    const user = await opened("ana@example.com");
    const alone = await spend(user, "2026-11-05", "10", "Mercado");
    const lock = await hold(alone);

    const results = await behind(
      lock,
      2,
      Promise.all([user.patch(uri(alone), { repeat_months: 3 }), user.patch(uri(alone), { repeat_months: 3 })]),
    );

    for (const { status, body } of results) {
      expect(status === 200 || (status === 422 && slug(body) === "already-repeated"), JSON.stringify(body)).toBe(true);
    }
    expect(results.some(({ status }) => status === 200)).toBe(true);
    expect((await run(user, "2026-11", 3)).map(place)).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe("series resize", () => {
  it("l1_l2_growing_appends_members_on_the_first_members_grid_with_the_edited_values", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 12);
    const third = await only(user, "2027-01");

    const edited = ok(await user.patch(following(third), { amount: "109.90", note: "fibra", repeat_months: 15 }));

    expect(place(edited)).toEqual([3, 15]);
    const entries = await run(user, "2026-11", 15);
    expect(fieldOf(entries.slice(12), "date")).toEqual(["2027-11-05", "2027-12-05", "2028-01-05"]);
    expect(fieldOf(entries.slice(12), "note")).toEqual(Array(3).fill("fibra"));
    expect(fieldOf(entries.slice(2), "amount")).toEqual(Array(13).fill("109.90"));
    expect(fieldOf(entries.slice(0, 2), "amount")).toEqual(["99.90", "99.90"]);
    expectRanked(entries, 15);
    await expectEmpty(user, "2028-02", 1);

    await repeat(user, "2029-01-31", "10", 4);
    const fourth = await only(user, "2029-04");
    ok(await user.patch(uri(fourth), { repeat_months: 6 }));
    const tail = await run(user, "2029-05", 2);
    expect(fieldOf(tail, "date")).toEqual(["2029-05-31", "2029-06-30"]);
    expect(place(tail[1] as Row)).toEqual([6, 6]);
  });

  it("l3_shrinking_from_the_third_deletes_the_tail_and_keeps_the_first_two", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const before = await run(user, "2026-11", 2);
    const third = await only(user, "2027-01");

    const shrunk = ok(await user.patch(uri(third), { repeat_months: 6 }));

    expect(place(shrunk)).toEqual([3, 6]);
    const kept = await run(user, "2026-11", 6);
    expect(fieldOf(kept.slice(0, 2), "id")).toEqual(fieldOf(before, "id"));
    expect(fieldOf(kept, "amount")).toEqual(Array(6).fill("10.00"));
    expectRanked(kept, 6);
    await expectEmpty(user, "2027-05", 6);
  });

  it("l3_l4_a_length_below_the_edited_member_or_above_60_writes_nothing", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const fifth = await only(user, "2027-03");

    for (const months of [4, 61, 1]) {
      const { status, body: problem } = await user.patch(following(fifth), { amount: "20", repeat_months: months });
      expect(status, String(months)).toBe(422);
      expect(firstField(problem)).toBe("repeat_months");
    }
    const entries = await run(user, "2026-11", 12);
    expect(fieldOf(entries, "amount")).toEqual(Array(12).fill("10.00"));
    expect(place(entries[11] as Row)).toEqual([12, 12]);

    expect(place(ok(await user.patch(uri(fifth), { repeat_months: 5 })))).toEqual([5, 5]);
    await expectEmpty(user, "2027-04", 8);
  });

  it("l3_the_floor_is_read_after_the_edited_members_own_date_change", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 4);
    const second = await only(user, "2026-12");

    const { status, body: problem } = await user.patch(uri(second), { date: "2027-03-20", repeat_months: 3 });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstField(problem)).toBe("repeat_months");
    expect((await only(user, "2026-12")).id).toBe(second.id);
    await expectEmpty(user, "2027-03", 1);

    expect(place(ok(await user.patch(uri(second), { date: "2027-03-20", repeat_months: 4 })))).toEqual([4, 4]);
  });

  it("l4_a_length_equal_to_the_total_writes_nothing", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 3);
    const before = await run(user, "2026-11", 3);

    const same = ok(await user.patch(uri(before[1] as Row), { repeat_months: 3 }));

    expect(place(same)).toEqual([2, 3]);
    expect(await run(user, "2026-11", 3)).toEqual(before);
    await expectEmpty(user, "2027-02", 1);
  });

  it("l4_growth_past_2100_is_refused_on_the_date", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2100-06-05", "10", 3);

    const { status, body: problem } = await user.patch(uri(first), { repeat_months: 12 });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstField(problem)).toBe("date");
    expect(place(await only(user, "2100-08"))).toEqual([3, 3]);
    await expectEmpty(user, "2100-09", 4);
  });

  it("l2_l6_this_scope_and_a_resize_in_one_patch", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 12);
    const third = await only(user, "2027-01");

    const edited = ok(await user.patch(`${uri(third)}?scope=this`, { amount: "120", repeat_months: 14 }));

    expect([edited.amount, place(edited)]).toEqual(["120.00", [3, 14]]);
    const amounts = Array<string>(14).fill("99.90");
    amounts[2] = "120.00";
    amounts[12] = "120.00";
    amounts[13] = "120.00";
    expect(fieldOf(await run(user, "2026-11", 14), "amount")).toEqual(amounts);
  });

  it("l5_an_installment_series_is_resized_without_a_resplit", async () => {
    const user = await opened("ana@example.com");
    await parcelas(user, "1000.01", 10);
    const second = await only(user, "2027-02");

    expect(place(ok(await user.patch(uri(second), { repeat_months: 12 })))).toEqual([2, 12]);

    const entries = await run(user, "2027-01", 12);
    expect(fieldOf(entries.slice(0, 9), "amount")).toEqual(Array(9).fill("100.00"));
    expect(entries[9]?.amount).toBe("100.01");
    expect(fieldOf(entries.slice(10), "amount")).toEqual(["100.00", "100.00"]);
    expect(fieldOf(entries.slice(10), "date")).toEqual(["2027-11-30", "2027-12-31"]);
    expect(amountSum(entries)).toBe("1200.01");

    ok(await user.patch(uri(second), { repeat_months: 8 }));
    expect(amountSum(await run(user, "2027-01", 8))).toBe("800.00");
    await expectEmpty(user, "2027-09", 4);
  });

  it("l6_a_failing_resize_leaves_the_series_as_it_was", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 3);

    await beforeMarch(async () => {
      const { status, body: problem } = await user.patch(following(first), { amount: "20", repeat_months: 6 });
      expect(status).toBe(422);
      expect(firstField(problem)).toBe("before_march");
    });
    const entries = await run(user, "2026-11", 3);
    expect(fieldOf(entries, "amount")).toEqual(Array(3).fill("10.00"));
    expect(place(entries[2] as Row)).toEqual([3, 3]);
    await expectEmpty(user, "2027-02", 1);
  });

  it("l1_growth_after_a_deleted_member_continues_after_the_last_month", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 12);
    expect((await user.delete(uri(await only(user, "2027-03")))).status).toBe(204);

    const grown = ok(await user.patch(uri(first), { repeat_months: 12 }));

    expect([place(grown), (grown.series as Row).last_date]).toEqual([[1, 12], "2027-11-05"]);
    expect((await only(user, "2027-10")).date).toBe("2027-10-05");
    expect((await only(user, "2027-11")).date).toBe("2027-11-05");
    await expectEmpty(user, "2027-12", 1);
  });

  it("l1_growth_after_the_first_member_moved_back_leaves_no_month_twice", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 12);
    ok(await user.patch(uri(first), { date: "2026-10-05" }));

    ok(await user.patch(uri(first), { repeat_months: 13 }));

    await expectEmpty(user, "2026-11", 1);
    const entries = await run(user, "2026-12", 12);
    expect([entries[10]?.date, entries[11]?.date]).toEqual(["2027-10-05", "2027-11-05"]);
    expect(place(entries[11] as Row)).toEqual([13, 13]);
    await expectEmpty(user, "2027-12", 1);
  });

  it("two_concurrent_grows_from_different_members_add_the_months_once", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const first = await only(user, "2026-11");
    const third = await only(user, "2027-01");
    const lock = await hold(first, third);

    const [fromFirst, fromThird] = await behind(
      lock,
      2,
      Promise.all([user.patch(uri(first), { repeat_months: 15 }), user.patch(uri(third), { repeat_months: 15 })]),
    );

    ok(fromFirst);
    ok(fromThird);
    expect(place((await run(user, "2026-11", 15))[14] as Row)).toEqual([15, 15]);
    await expectEmpty(user, "2028-02", 1);
  });

  it("a_grow_waits_for_a_following_delete_of_the_same_series", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 12);
    const tenth = await only(user, "2027-08");
    const lock = await hold(await only(user, "2027-10"));

    const [deleted, grown] = await Promise.all([
      user.delete(following(tenth)),
      (async () => {
        await waiting(1);
        return behind(lock, 2, user.patch(uri(first), { repeat_months: 15 }));
      })(),
    ]);

    expect(deleted.status, JSON.stringify(deleted.body)).toBe(204);
    ok(grown);
    expect(place((await run(user, "2026-11", 15))[14] as Row)).toEqual([15, 15]);
    await expectEmpty(user, "2028-02", 1);
  });

  it("l3_r6_a_following_shrink_rewrites_the_kept_members_then_drops_the_tail", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const third = await only(user, "2027-01");

    expect(place(ok(await user.patch(following(third), { amount: "20", repeat_months: 6 })))).toEqual([3, 6]);

    expect(fieldOf(await run(user, "2026-11", 6), "amount")).toEqual([
      "10.00",
      "10.00",
      "20.00",
      "20.00",
      "20.00",
      "20.00",
    ]);
    await expectEmpty(user, "2027-05", 6);
  });

  it("l1_growth_reads_the_span_after_the_edited_members_own_date_change", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 3);
    const third = await only(user, "2027-01");

    const grown = ok(await user.patch(uri(third), { date: "2027-02-10", repeat_months: 5 }));

    expect([place(grown), (grown.series as Row).last_date]).toEqual([[3, 5], "2027-04-10"]);
    await expectEmpty(user, "2027-01", 1);
    expect(fieldOf(await run(user, "2027-02", 3), "date")).toEqual(["2027-02-10", "2027-03-10", "2027-04-10"]);
    await expectEmpty(user, "2027-05", 1);
  });

  it("resizing_another_users_member_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = await repeat(ana, "2026-11-05", "10", 3);

    for (const months of [2, 6]) {
      expect((await bia.patch(uri(first), { repeat_months: months })).status, String(months)).toBe(404);
    }
    expect(place(await only(ana, "2027-01"))).toEqual([3, 3]);
    await expectEmpty(ana, "2027-02", 1);
  });
});

describe("series moves", () => {
  it("m1_m3_following_moves_this_and_later_members_and_growth_keeps_the_new_day", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 12);
    const fifth = await only(user, "2027-03");

    const moved = ok(await user.patch(following(fifth), { date: "2027-03-10" }));

    expect([moved.date, place(moved), (moved.series as Row).last_date]).toEqual(["2027-03-10", [5, 12], "2027-10-10"]);
    const entries = await run(user, "2026-11", 12);
    expect(fieldOf(entries.slice(0, 4), "date")).toEqual(daysFrom("2026-11", 4, "05"));
    expect(fieldOf(entries.slice(4), "date")).toEqual(daysFrom("2027-03", 8, "10"));
    expect(fieldOf(entries, "amount")).toEqual(Array(12).fill("99.90"));
    expectRanked(entries, 12);

    ok(await user.patch(uri(fifth), { repeat_months: 15 }));

    const grown = await run(user, "2026-11", 15);
    expect(fieldOf(grown.slice(12), "date")).toEqual(daysFrom("2027-11", 3, "10"));
    expectRanked(grown, 15);
  });

  it("m1_m2_the_whole_series_from_the_first_member_lands_clamped_in_each_month", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2027-01-10", "10", 4);

    ok(await user.patch(following(first), { date: "2027-01-31" }));

    let entries = await run(user, "2027-01", 4);
    expect(fieldOf(entries, "date")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expectRanked(entries, 4);

    ok(await user.patch(following(entries[1] as Row), { date: "2027-02-27" }));

    entries = await run(user, "2027-01", 4);
    expect(fieldOf(entries, "date")).toEqual(["2027-01-31", "2027-02-27", "2027-03-27", "2027-04-27"]);

    ok(await user.patch(following(entries[1] as Row), { note: "luz" }));

    expect(fieldOf(await run(user, "2027-01", 4), "date")).toEqual([
      "2027-01-31",
      "2027-02-27",
      "2027-03-27",
      "2027-04-27",
    ]);
  });

  it("m4_a_month_change_with_following_is_refused_but_this_still_moves_one_row", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 12);
    const fifth = await only(user, "2027-03");

    const { status, body: problem } = await user.patch(following(fifth), { date: "2027-04-05", amount: "50" });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstError(problem)).toEqual({
      field: "date",
      message: "must stay in this entry's month when the series moves",
    });
    const entries = await run(user, "2026-11", 12);
    expect(fieldOf(entries, "amount")).toEqual(Array(12).fill("99.90"));
    expect(fieldOf(entries.slice(4), "date")).toEqual(daysFrom("2027-03", 8, "05"));

    ok(await user.patch(`${uri(fifth)}?scope=this`, { date: "2027-04-05" }));

    await expectEmpty(user, "2027-03", 1);
    expect(await month(user, "2027-04")).toHaveLength(2);
    expect((await only(user, "2027-05")).date).toBe("2027-05-05");
  });

  it("m5_a_month_holding_two_members_blocks_a_move_through_it_and_writes_nothing", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    ok(await user.patch(uri(await only(user, "2027-01")), { date: "2027-02-20" }));
    const second = await only(user, "2026-12");
    const february = await month(user, "2027-02");

    for (const [entry, date] of [
      [second, "2026-12-10"],
      [february[0] as Row, "2027-02-21"],
      [february[1] as Row, "2027-02-06"],
    ] as const) {
      const { status, body: problem } = await user.patch(following(entry), { date, note: "x" });
      expect(status, `${date} ${JSON.stringify(problem)}`).toBe(422);
      expect(firstError(problem)).toEqual({
        field: "date",
        message: "must not move a series with two entries in one month",
      });
    }
    expect(await only(user, "2026-12")).toEqual(second);
    expect(await month(user, "2027-02")).toEqual(february);
    const fifth = await only(user, "2027-03");

    expect(place(ok(await user.patch(following(fifth), { date: "2027-03-10" })))).toEqual([5, 12]);

    expect(fieldOf(await run(user, "2027-03", 8), "date")).toEqual(daysFrom("2027-03", 8, "10"));
    expect(fieldOf(await month(user, "2027-02"), "date")).toEqual(fieldOf(february, "date"));
  });

  it("m5_a_first_member_moved_alone_to_an_empty_month_still_moves_the_whole_series", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 3);
    ok(await user.patch(uri(first), { date: "2026-10-05" }));

    ok(await user.patch(following(first), { date: "2026-10-20" }));

    await expectEmpty(user, "2026-11", 1);
    const entries = [await only(user, "2026-10"), await only(user, "2026-12"), await only(user, "2027-01")];
    expect(fieldOf(entries, "date")).toEqual(["2026-10-20", "2026-12-20", "2027-01-20"]);
    expectRanked(entries, 3);
  });

  it("m6_an_installment_series_moves_its_day_without_touching_the_money", async () => {
    const user = await opened("ana@example.com");
    const first = await parcelas(user, "1000.01", 10);

    ok(await user.patch(following(first), { date: "2027-01-25" }));

    const entries = await run(user, "2027-01", 10);
    expect(fieldOf(entries, "date")).toEqual(daysFrom("2027-01", 10, "25"));
    expect(amountSum(entries)).toBe("1000.01");
    expect(entries[9]?.amount).toBe("100.01");
    expectRanked(entries, 10);
  });

  it("moving_another_users_series_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = await repeat(ana, "2026-11-05", "10", 3);

    expect((await bia.patch(following(first), { date: "2026-11-10" })).status).toBe(404);

    expect(fieldOf(await run(ana, "2026-11", 3), "date")).toEqual(daysFrom("2026-11", 3, "05"));
  });

  it("m6_the_whole_series_before_the_opening_date_is_refused_and_nothing_moves", async () => {
    const user = await opened("ana@example.com", "2026-11-10");
    const first = await repeat(user, "2026-11-15", "10", 3);

    const { status, body: problem } = await user.patch(following(first), { date: "2026-11-05" });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(slug(problem)).toBe("before-opening-date");
    expect(fieldOf(await run(user, "2026-11", 3), "date")).toEqual(daysFrom("2026-11", 3, "15"));
  });

  it("m1_m3_a_following_move_and_a_resize_in_one_patch_grow_on_the_new_day", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const fifth = await only(user, "2027-03");

    expect(place(ok(await user.patch(following(fifth), { date: "2027-03-10", repeat_months: 15 })))).toEqual([5, 15]);

    const entries = await run(user, "2026-11", 15);
    expect(fieldOf(entries, "date")).toEqual([...daysFrom("2026-11", 4, "05"), ...daysFrom("2027-03", 11, "10")]);
    expectRanked(entries, 15);
    await expectEmpty(user, "2028-02", 1);
  });

  it("a_following_delete_queues_behind_a_resize_blocked_on_a_member", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 12);
    const fifth = await only(user, "2027-03");
    const tenth = await only(user, "2027-08");
    const lock = await hold(await only(user, "2027-10"));

    const [grown, deleted] = await Promise.all([
      user.patch(following(tenth), { repeat_months: 15 }),
      (async () => {
        await waiting(1);
        return behind(lock, 2, user.delete(following(fifth)));
      })(),
    ]);

    ok(grown);
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(204);
    expectRanked(await run(user, "2026-11", 4), 4);
    await expectEmpty(user, "2027-03", 11);
  });

  it("a_following_edit_queued_behind_a_move_rereads_the_new_day", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 12);
    const fifth = await only(user, "2027-03");
    const lock = await hold(await only(user, "2027-10"));

    const [moved, noted] = await Promise.all([
      user.patch(following(first), { date: "2026-11-10" }),
      (async () => {
        await waiting(1);
        return behind(lock, 2, user.patch(following(fifth), { note: "fibra" }));
      })(),
    ]);

    ok(moved);
    expect(ok(noted).date).toBe("2027-03-10");
    const entries = await run(user, "2026-11", 12);
    expect(fieldOf(entries, "date")).toEqual(daysFrom("2026-11", 12, "10"));
    expect(fieldOf(entries, "note")).toEqual([...Array(4).fill(null), ...Array(8).fill("fibra")]);
    expectRanked(entries, 12);
  });

  it("a_resize_waits_for_a_this_delete_of_a_member", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-05", "10", 12);
    const last = await only(user, "2027-10");
    const lock = await hold(last);

    const [deleted, grown] = await Promise.all([
      user.delete(uri(last)),
      (async () => {
        await waiting(1);
        return behind(lock, 2, user.patch(uri(first), { repeat_months: 15 }));
      })(),
    ]);

    expect(deleted.status, JSON.stringify(deleted.body)).toBe(204);
    ok(grown);
    expectRanked(await run(user, "2026-11", 15), 15);
    await expectEmpty(user, "2028-02", 1);
  });

  it("sol67_a_period_delete_queues_behind_a_following_edit_of_a_series_it_cuts", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 15);
    const thirteenth = await only(user, "2027-11");
    for (const value of ["2027-12", "2027-11"]) {
      ok(await user.patch(uri(await only(user, value)), { note: "antes" }));
    }
    await db().execute(sql`ANALYZE transactions`);
    const lock = await hold(await only(user, "2028-01"));

    const [edited, wiped] = await Promise.all([
      user.patch(following(thirteenth), { note: "fibra" }),
      (async () => {
        await waiting(1);
        return behind(lock, 2, user.delete(`${TRANSACTIONS}?period=2027`));
      })(),
    ]);

    ok(edited);
    expect(ok(wiped).deleted).toBe(12);
    await expectEmpty(user, "2027-01", 12);
    const entries = [await only(user, "2026-11"), await only(user, "2026-12"), await only(user, "2028-01")];
    expectRanked(entries, 3);
    expect(entries[2]?.note).toBe("fibra");
  });
});

describe("series on cards", () => {
  const onCard = (date: string, category: string, card: string, extra: Row = {}): Row => ({
    date,
    amount: "30",
    kind: "daily",
    category_id: category,
    card_id: card,
    ...extra,
  });

  it("d28_an_archived_card_reaches_no_new_or_later_entry", async () => {
    const ana = await opened("ana@example.com");
    const porto = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const gasto = await categoryId(ana, "Gasto");
    const single = await created(ana, onCard("2026-11-05", gasto, porto));
    const series = await created(ana, onCard("2026-11-06", gasto, porto, { repeat_months: 3 }));
    await archiveCard(porto);

    for (const [path, patch] of [
      [uri(single), { repeat_months: 3 }],
      [uri(series), { repeat_months: 5 }],
    ] as const) {
      const { status, body: problem } = await ana.patch(path, patch);
      expect(status, JSON.stringify(patch)).toBe(422);
      expect(firstField(problem)).toBe("card_id");
    }
    // From its due day on, the archived card's fatura is an entry of the month too.
    const januaryPurchases = async () =>
      (await month(ana, "2027-01"))
        .filter((entry) => entry.kind === "daily")
        .map((entry) => [entry.note, entry.card_id]);
    expect(await januaryPurchases()).toEqual([[null, porto]]);
    ok(await ana.patch(following(series), { note: "Feira" }));
    expect(await januaryPurchases()).toEqual([["Feira", porto]]);
    expect(ok(await ana.patch(uri(series), { repeat_months: 2 })).card_id).toBe(porto);
  });

  it("d36_a_card_subscription_grows_on_its_card_until_the_card_is_archived", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const porto = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const market = await categoryId(ana, "Mercado");
    const bounded = (months: number) => onCard(todaySaoPaulo(), market, porto, { repeat_months: months });
    const three = await created(ana, bounded(3));
    const hers = await fixo(bia, "daily", "Mercado");

    const fixed = ok(await ana.patch(uri(three), { open_ended: true }));
    const subscription = await fixo(ana, "daily", "Mercado", { card_id: porto });

    expect((fixed.series as Row).open_ended).toBe(true);
    expect([subscription.card_id, (subscription.series as Row).open_ended]).toEqual([porto, true]);
    expect((await ana.get("/api/forecast")).status).toBe(200);
    for (const series of [three, subscription]) {
      expect(await members(series)).toBe(12);
      expect((await member(ana, series, 12)).card_id).toBe(porto);
    }

    const two = await created(ana, bounded(2));
    await trim(subscription);
    const behindNow = await members(subscription);
    await archiveCard(porto);
    const { status, body: problem } = await ana.patch(uri(two), { open_ended: true });
    expect(status, JSON.stringify(problem)).toBe(422);
    expect(firstField(problem)).toBe("card_id");
    expect((await ana.get("/api/forecast")).status).toBe(200);
    expect(await members(subscription)).toBe(behindNow);
    expect(await members(hers)).toBe(12);
    expect((await member(bia, hers, 12)).card_id).toBeNull();
  });

  it("sol295_growth_raises_an_early_full_payment_in_as_many_queries_however_many_dates_it_adds", async () => {
    const queriesToGrow = async (email: string, paidMonth: string): Promise<number> => {
      const user = await opened(email);
      const porto = await insertCard(await categoryId(user, "Cartão"), "Porto");
      const weekly = await fixo(user, "daily", "Mercado", { card_id: porto, repeat_every: "week" });
      await trim(weekly);
      const closing = `${addDays(`${paidMonth}-01`, -1).slice(0, 7)}-03`;
      const nextClosing = `${paidMonth}-03`;
      const category = await categoryId(user, "Mercado");
      await created(user, { date: closing, amount: "50", kind: "daily", category_id: category, card_id: porto });
      const payment = await insertPayment(porto, `${paidMonth}-10`, "50");
      const query = vi.spyOn(Client.prototype, "query");
      const { status } = await user.get("/api/forecast");
      const queries = query.mock.calls.length;
      query.mockRestore();
      expect(status).toBe(200);
      const inFatura = (await memberDates(weekly)).filter((date) => date >= closing && date < nextClosing);
      expect(inFatura.length).toBeGreaterThanOrEqual(4);
      const paid = (await month(user, paidMonth)).find((entry) => entry.id === payment);
      expect(paid?.amount).toBe(`${50 + 30 * inFatura.length}.00`);
      return queries;
    };

    const nearHorizon = await queriesToGrow("ana@example.com", monthsAhead(11));

    expect(await queriesToGrow("bia@example.com", monthsAhead(4))).toBe(nearHorizon);
  });
});

describe("series steps", () => {
  it("d32_a_weekly_series_lands_every_seven_days_and_grows_after_the_last", async () => {
    const user = await opened("ana@example.com");
    const first = await repeat(user, "2026-11-12", "150", 8, "week");

    expect([(first.series as Row).every, (first.series as Row).last_date]).toEqual(["week", "2026-12-31"]);
    const entries = await entriesFrom(user, "2026-11", 2);
    expect(fieldOf(entries, "date")).toEqual([
      "2026-11-12",
      "2026-11-19",
      "2026-11-26",
      "2026-12-03",
      "2026-12-10",
      "2026-12-17",
      "2026-12-24",
      "2026-12-31",
    ]);
    expectRanked(entries, 8);

    expect((ok(await user.patch(uri(first), { repeat_months: 10 })).series as Row).every).toBe("week");

    const added = await entriesFrom(user, "2027-01", 1);
    expect(fieldOf(added, "date")).toEqual(["2027-01-07", "2027-01-14"]);
    expect(((added[1] as Row).series as Row).every).toBe("week");
    expect(place(added[1] as Row)).toEqual([10, 10]);
  });

  it("d32_a_yearly_series_from_29_february_returns_to_29_in_leap_years", async () => {
    const ana = await opened("ana@example.com", "2024-01-01");
    const bia = await opened("bia@example.com", "2024-01-01");
    expect(((await repeat(bia, "2024-02-29", "1200", 5, "year")).series as Row).last_date).toBe("2028-02-29");
    const first = await repeat(ana, "2024-02-29", "1200", 4, "year");

    expect((first.series as Row).every).toBe("year");
    const dates: unknown[] = [];
    for (const value of ["2024-02", "2025-02", "2026-02", "2027-02"]) dates.push((await only(ana, value)).date);
    expect(dates).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28"]);
    expect(await month(ana, "2024-03")).toEqual([]);

    const grown = ok(await ana.patch(uri(first), { repeat_months: 5 }));

    expect((grown.series as Row).last_date).toBe("2028-02-29");
    expect(place(await only(ana, "2028-02"))).toEqual([5, 5]);
  });

  it("d32_a_weekly_following_move_stays_in_each_week", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-12", "150", 4, "week");
    let entries = await entriesFrom(user, "2026-11", 2);

    ok(await user.patch(following(entries[1] as Row), { date: "2026-11-16" }));

    entries = await entriesFrom(user, "2026-11", 2);
    expect(fieldOf(entries, "date")).toEqual(["2026-11-12", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expectRanked(entries, 4);

    const outside = await user.patch(following(entries[1] as Row), { date: "2026-11-23" });

    expect(outside.status, JSON.stringify(outside.body)).toBe(422);
    expect(firstError(outside.body)).toEqual({
      field: "date",
      message: "must stay in this entry's week when the series moves",
    });

    ok(await user.patch(`${uri(entries[2] as Row)}?scope=this`, { date: "2026-11-17" }));
    const shared = await user.patch(following(entries[1] as Row), { date: "2026-11-18", amount: "99" });

    expect(shared.status, JSON.stringify(shared.body)).toBe(422);
    expect((firstError(shared.body) as Row).message).toBe("must not move a series with two entries in one week");
    entries = await entriesFrom(user, "2026-11", 2);
    expect(fieldOf(entries, "date")).toEqual(["2026-11-12", "2026-11-16", "2026-11-17", "2026-11-30"]);
    expect(fieldOf(entries, "amount")).toEqual(Array(4).fill("150.00"));
  });

  it("d32_another_users_weekly_series_is_not_found", async () => {
    const ana = await opened("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const first = await repeat(ana, "2026-11-12", "10", 3, "week");

    expect((await bia.patch(following(first), { date: "2026-11-09" })).status).toBe(404);
    expect((await bia.patch(uri(first), { repeat_months: 5, repeat_every: "week" })).status).toBe(404);
    expect((await bia.delete(following(first))).status).toBe(404);
    const entries = await entriesFrom(ana, "2026-11", 1);
    expect(fieldOf(entries, "date")).toEqual(["2026-11-12", "2026-11-19", "2026-11-26"]);
    expectRanked(entries, 3);
  });

  it("d32_d33_an_all_move_keeps_each_weekly_and_yearly_member_in_its_period", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-12", "150", 4, "week");
    const weeks = await entriesFrom(user, "2026-11", 2);

    ok(await user.patch(all(weeks[2] as Row), { date: "2026-11-23" }));

    const movedWeeks = await entriesFrom(user, "2026-11", 2);
    expect(fieldOf(movedWeeks, "date")).toEqual(["2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30"]);
    expectRanked(movedWeeks, 4);

    await repeat(user, "2027-03-10", "900", 3, "year");
    ok(await user.patch(all(await only(user, "2028-03")), { date: "2028-03-31" }));

    const years = [await only(user, "2027-03"), await only(user, "2028-03"), await only(user, "2029-03")];
    expect(fieldOf(years, "date")).toEqual(["2027-03-31", "2028-03-31", "2029-03-31"]);
    expectRanked(years, 3);
  });
});

describe("series scope all", () => {
  it("d33_all_from_a_middle_member_rewrites_every_member", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "99.90", 6);
    const third = await only(user, "2027-01");
    const food = await categoryId(user, "Comer fora");

    const edited = ok(await user.patch(all(third), { category_id: food, amount: "120", note: "nova" }));

    expect(place(edited)).toEqual([3, 6]);
    const entries = await run(user, "2026-11", 6);
    expect(fieldOf(entries, "amount")).toEqual(Array(6).fill("120.00"));
    expect(fieldOf(entries, "note")).toEqual(Array(6).fill("nova"));
    expect(fieldOf(entries, "date")).toEqual(daysFrom("2026-11", 6, "05"));
    expect(entries.map((entry) => (entry.category as Row).name)).toEqual(Array(6).fill("Comer fora"));
    expectRanked(entries, 6);
  });

  it("d33_delete_all_from_a_middle_member_removes_the_whole_series", async () => {
    const user = await opened("ana@example.com");
    await repeat(user, "2026-11-05", "10", 6);
    const alone = await spend(user, "2026-11-20", "7", "Mercado");

    expect((await user.delete(all(await only(user, "2027-01")))).status).toBe(204);

    expect((await only(user, "2026-11")).id).toBe(alone.id);
    await expectEmpty(user, "2026-12", 5);
  });

  it("d33_all_from_the_first_member_equals_following", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const body = { amount: "5", date: "2026-11-20" };
    ok(await ana.patch(following(await repeat(ana, "2026-11-05", "10", 3)), body));

    ok(await bia.patch(all(await repeat(bia, "2026-11-05", "10", 3)), body));

    const byFollowing = await run(ana, "2026-11", 3);
    const byAll = await run(bia, "2026-11", 3);
    for (const field of ["date", "amount"]) expect(fieldOf(byAll, field)).toEqual(fieldOf(byFollowing, field));
    expect(fieldOf(byAll, "date")).toEqual(daysFrom("2026-11", 3, "20"));
    expect((await bia.delete(all(byAll[0] as Row))).status).toBe(204);
    await expectEmpty(bia, "2026-11", 3);
  });

  it("d33_an_all_move_lands_every_member_on_the_new_day_and_refuses_before_the_opening_date", async () => {
    const ana = await opened("ana@example.com", "2026-03-01");
    await repeat(ana, "2026-03-10", "10", 3);

    ok(await ana.patch(all(await only(ana, "2026-04")), { date: "2026-04-05" }));

    const entries = await run(ana, "2026-03", 3);
    expect(fieldOf(entries, "date")).toEqual(daysFrom("2026-03", 3, "05"));
    expectRanked(entries, 3);
    const outside = await ana.patch(all(entries[1] as Row), { date: "2026-05-05" });
    expect(outside.status, JSON.stringify(outside.body)).toBe(422);
    expect(firstField(outside.body)).toBe("date");

    const bia = await opened("bia@example.com", "2026-03-08");
    await repeat(bia, "2026-03-10", "10", 3);

    const { status, body: problem } = await bia.patch(all(await only(bia, "2026-04")), { date: "2026-04-05" });

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(slug(problem)).toBe("before-opening-date");
    expect(fieldOf(await run(bia, "2026-03", 3), "date")).toEqual(daysFrom("2026-03", 3, "10"));
  });

  it("d33_another_users_member_is_not_found_with_all", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    await repeat(ana, "2026-11-05", "10", 3);
    await repeat(bia, "2026-11-05", "10", 3);
    const second = await only(ana, "2026-12");

    expect((await bia.patch(all(second), { amount: "1" })).status).toBe(404);
    expect((await bia.delete(all(second))).status).toBe(404);

    for (const user of [ana, bia]) {
      expect(fieldOf(await run(user, "2026-11", 3), "amount")).toEqual(Array(3).fill("10.00"));
    }
  });
});

describe("open series", () => {
  /** Reads the ledger's current month, which grows the user's open series through the horizon. */
  const grow = async (user: Session) => {
    const { status } = await user.get("/api/forecast");
    expect(status).toBe(200);
  };

  it("d36_a_fixo_salario_is_written_through_the_horizon", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    await spend(bia, todaySaoPaulo(), "10", "Mercado");

    const salary = await fixo(ana, "income", "Salário", { amount: "5305" });

    expect([(salary.series as Row).open_ended, (salary.series as Row).every, place(salary)]).toEqual([
      true,
      "month",
      [1, 12],
    ]);
    const entries = await run(ana, thisMonth(), 12);
    expect(fieldOf(entries, "amount")).toEqual(Array(12).fill("5305.00"));
    expect(entries.every((entry) => (entry.series as Row).open_ended === true)).toBe(true);
    expect(place(entries[11] as Row)).toEqual([12, 12]);
    expect(entries[11]?.date).toBe((salary.series as Row).last_date);
    expect((await only(bia, thisMonth())).series).toBeNull();
  });

  it.each([
    ["alone", async (user: Session, last: Row) => user.delete(uri(last))],
    ["with its month", async (user: Session) => user.delete(`${TRANSACTIONS}?period=${monthsAhead(11)}`)],
  ])("sol294_the_last_member_of_an_open_series_deleted_%s_stays_deleted", async (_how, remove) => {
    const ana = await opened("ana@example.com");
    const salary = await fixo(ana, "income", "Salário");

    expect((await remove(ana, await member(ana, salary, 12))).status).toBeLessThan(300);

    await grow(ana);
    await expectEmpty(ana, monthsAhead(11), 1);
    expect(await members(salary), "the series goes on after the gap").toBe(12);
    expect((await only(ana, monthsAhead(12))).amount).toBe("30.00");
  });

  it("sol294_a_period_delete_answers_the_number_it_announced", async () => {
    const ana = await opened("ana@example.com");
    await fixo(ana, "income", "Salário");
    const year = monthsAhead(11).slice(0, 4);
    const announced = await count(ana, year);

    expect(await wipe(ana, year)).toBe(announced);
  });

  it("sol294_deleting_the_only_member_of_an_open_series_ends_it", async () => {
    const ana = await opened("ana@example.com");
    const bonus = await fixo(ana, "income", "Salário", { repeat_every: "year" });

    expect((await ana.delete(uri(bonus))).status).toBe(204);

    await grow(ana);
    expect(await members(bonus)).toBe(0);
  });

  const readTwice = async (user: Session, viewed: string) => {
    const reads = await Promise.all([1, 2].map(() => user.get(`/api/months/${viewed}`)));
    expect(reads.map(({ status }) => status)).toEqual([200, 200]);
  };

  it.each([
    ["alone", (user: Session, last: Row) => user.delete(uri(last))],
    [
      "with_its_month",
      (user: Session, last: Row) => user.delete(`${TRANSACTIONS}?period=${String(last.date).slice(0, 7)}`),
    ],
  ])("sol299_last_members_deleted_%s_at_the_60_month_cap_stay_deleted", async (_how, remove) => {
    const ana = await opened("ana@example.com");
    const salary = await fixo(ana, "income", "Salário");
    await readTwice(ana, monthsAhead(59));
    expect(await members(salary)).toBe(60);

    for (const position of [60, 59]) {
      expect((await remove(ana, await member(ana, salary, position))).status).toBeLessThan(300);
      await readTwice(ana, monthsAhead(59));
      expect(await members(salary)).toBe(position - 1);
    }
    expect(await month(ana, monthsAhead(58))).toEqual([]);
  });

  it("sol299_a_last_member_deleted_at_the_entry_quota_stays_deleted_and_the_series_goes_on", async () => {
    const ana = await opened("ana@example.com");
    const salary = await fixo(ana, "income", "Salário");
    const last = await member(ana, salary, 12);
    await fillTo(ana, salary, CEILING);

    expect((await ana.delete(uri(last))).status).toBe(204);

    await grow(ana);
    expect(await members(salary)).toBe(11);
    expect(await month(ana, monthsAhead(12))).toHaveLength(1);
    await expectEmpty(ana, monthsAhead(11), 1);
  });

  it("sol299_a_weekly_series_goes_on_the_day_after_a_deleted_month", async () => {
    const ana = await opened("ana@example.com");
    const dayAfter = addDays(horizonEnd(), 1);
    const start = addDays(dayAfter, -7 * Math.ceil(daysBetween(todaySaoPaulo(), dayAfter) / 7));
    const weeks = await fixo(ana, "daily", "Mercado", { date: start, repeat_every: "week" });
    await fillTo(ana, weeks, CEILING);

    await wipe(ana, monthsAhead(11));

    await expectEmpty(ana, monthsAhead(11), 1);
    await month(ana, monthsAhead(12));
    const dates = await memberDates(weeks);
    expect(dates).toContain(dayAfter);
    expect(dates.filter((date) => date.startsWith(monthsAhead(11)))).toEqual([]);
  });

  it("sol299_a_year_deleted_from_a_yearly_series_stays_deleted_when_the_year_before_moves", async () => {
    const ana = await opened("ana@example.com");
    const bonus = await fixo(ana, "income", "Salário", { repeat_every: "year" });
    const inYears = async (years: number) =>
      (await month(ana, monthsAhead(12 * years))).find(({ series }) => series) as Row;
    const last = await inYears(3);
    await fillTo(ana, bonus, CEILING);
    expect((await ana.delete(uri(last))).status).toBe(204);
    const before = await inYears(2);
    const december = (years: number) => `${Number(String(before.date).slice(0, 4)) + years}-12`;
    ok(await ana.patch(uri(before), { date: `${december(0)}-15` }));

    await month(ana, december(1));
    expect(await members(bonus)).toBe(3);

    await month(ana, december(2));
    expect((await memberDates(bonus)).at(-1)).toBe(`${december(2)}-15`);
  });

  it("sol299_a_last_member_deleted_before_paid_faturas_stays_deleted", async () => {
    const ana = await opened("ana@example.com");
    const card = await insertCard(await categoryId(ana, "Cartão"), "Porto");
    const streaming = await fixo(ana, "daily", "Mercado", { card_id: card });
    for (const ahead of [12, 13]) await insertPayment(card, `${monthsAhead(ahead)}-10`, "30");
    const last = await member(ana, streaming, 12);

    expect((await ana.delete(uri(last))).status).toBe(204);

    await grow(ana);
    expect(await memberDates(streaming)).not.toContain(last.date);
  });

  it("sol299_a_stopped_series_opened_again_grows_from_its_last_member", async () => {
    const ana = await opened("ana@example.com");
    const salary = await fixo(ana, "income", "Salário");
    await readTwice(ana, monthsAhead(59));
    expect((await ana.delete(uri(await member(ana, salary, 60)))).status).toBe(204);
    const second = await member(ana, salary, 2);
    ok(await ana.patch(uri(second), { open_ended: false }));

    ok(await ana.patch(uri(second), { open_ended: true }));

    await grow(ana);
    expect(await members(salary)).toBe(12);
  });

  it("d36_concurrent_reads_grow_an_open_series_once", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const salary = await fixo(ana, "income", "Salário");
    const hers = await fixo(bia, "income", "Salário");
    await trim(salary);
    await trim(hers);
    const behindHers = await members(hers);
    const lock = await holdSeries(salary);

    const [reads] = await Promise.all([
      Promise.all([ana.get("/api/forecast"), ana.get("/api/forecast")]),
      releaseWhenWaiting(lock, 2),
    ]);

    expect(reads.map(({ status }) => status)).toEqual([200, 200]);
    expect(await members(salary)).toBe(12);
    expect(place((await run(ana, thisMonth(), 12))[11] as Row)).toEqual([12, 12]);
    expect(await members(hers)).toBe(behindHers);
  });

  it("d36_weekly_and_yearly_open_series_grow_by_their_step", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const weeks = await fixo(ana, "daily", "Mercado", { repeat_every: "week" });
    const years = await fixo(ana, "income", "Salário", { repeat_every: "year" });
    const hers = await fixo(bia, "daily", "Mercado", { repeat_every: "week" });
    await trim(weeks);
    await trim(hers);
    const behindHers = await members(hers);
    expect(await members(years)).toBe(1);

    await grow(ana);

    const dates = await memberDates(weeks);
    expect(dates[0]).toBe(todaySaoPaulo());
    expect(weekly(dates)).toBe(true);
    const last = dates.at(-1) ?? "";
    expect(last <= horizonEnd() && horizonEnd() < addDays(last, 7)).toBe(true);
    expect(await members(years)).toBe(1);

    const threeYears = monthsAhead(36);
    const view = await ana.get(`/api/months/${threeYears}`);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    const entry = (await month(ana, threeYears)).find((found) => seriesId(found) === seriesId(years)) as Row;
    expect([place(entry), entry.amount]).toEqual([[4, 4], "30.00"]);
    expect(await members(hers)).toBe(behindHers);
  });

  it("d36_parar_serie_keeps_this_member_and_the_earlier_ones", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const salary = await fixo(ana, "income", "Salário");
    const hers = await fixo(bia, "income", "Salário");
    const second = await member(ana, salary, 2);

    const stopped = ok(await ana.patch(uri(second), { open_ended: false }));

    expect([(stopped.series as Row).open_ended, place(stopped)]).toEqual([false, [2, 2]]);
    await grow(ana);
    expect([await members(salary), await members(salary, true)]).toEqual([2, 0]);
    const kept = await run(ana, thisMonth(), 2);
    expect(fieldOf(kept, "amount")).toEqual(["30.00", "30.00"]);
    expect(fieldOf(kept, "id")).toEqual([salary.id, second.id]);

    const undone = ok(await ana.patch(uri(second), { open_ended: true }));

    expect((undone.series as Row).open_ended).toBe(true);
    await grow(ana);
    expect(place((await run(ana, thisMonth(), 12))[11] as Row)).toEqual([12, 12]);
    expect([await members(hers), await members(hers, true)]).toEqual([12, 12]);
  });

  it("d36_a_12x_series_turns_fixo_without_doubling_a_month", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const salary = await created(ana, {
      date: todaySaoPaulo(),
      amount: "1000",
      kind: "income",
      category_id: await categoryId(ana, "Salário"),
      repeat_months: 12,
    });
    const hers = await repeat(bia, todaySaoPaulo(), "10", 12);

    const fixed = ok(await ana.patch(uri(salary), { open_ended: true }));

    expect((fixed.series as Row).open_ended).toBe(true);
    expect(await members(salary, true)).toBe(12);
    await grow(ana);
    expect(await members(salary)).toBe(12);
    expect((await ana.get(`/api/months/${monthsAhead(14)}`)).status).toBe(200);
    expect(place((await run(ana, thisMonth(), 15))[14] as Row)).toEqual([15, 15]);
    expect([await members(hers), await members(hers, true)]).toEqual([12, 0]);
  });

  it("d36_open_series_edges", async () => {
    const ana = await opened("ana@example.com");
    const bia = await opened("bia@example.com");
    const today = todaySaoPaulo();
    const salaryId = await categoryId(ana, "Salário");
    const standalone = await created(ana, { date: today, amount: "50", kind: "income", category_id: salaryId });

    const both = await ana.patch(uri(standalone), { open_ended: true, repeat_months: 6 });
    expect(both.status, JSON.stringify(both.body)).toBe(422);
    expect(firstField(both.body)).toBe("open_ended");
    const daily = await spend(ana, today, "10", "Mercado");
    const rent = await categoryId(ana, "Aluguel");
    const bill = await ana.patch(uri(daily), { open_ended: true, kind: "bill", category_id: rent });
    expect(bill.status, JSON.stringify(bill.body)).toBe(422);
    expect(firstField(bill.body)).toBe("open_ended");
    const payment = await insertPayment(await insertBill(rent, "Aluguel"), today, "1500");
    const paid = await ana.patch(`${TRANSACTIONS}/${payment}`, { open_ended: true });
    expect(paid.status, JSON.stringify(paid.body)).toBe(422);
    expect(slug(paid.body)).toBe("repeat-not-allowed-on-bill-payment");

    const weeks = ok(await ana.patch(uri(standalone), { open_ended: true, repeat_every: "week" }));
    expect([(weeks.series as Row).open_ended, (weeks.series as Row).every]).toEqual([true, "week"]);
    await grow(ana);
    const dates = await memberDates(weeks);
    expect(dates[0]).toBe(today);
    expect(weekly(dates)).toBe(true);
    expect(horizonEnd() < addDays(dates.at(-1) ?? "", 7)).toBe(true);

    const salary = await fixo(ana, "income", "Salário");
    const third = await member(ana, salary, 3);
    const resized = await ana.patch(uri(third), { repeat_months: 6 });
    expect(resized.status, JSON.stringify(resized.body)).toBe(422);
    expect(firstError(resized.body)).toEqual({
      field: "repeat_months",
      message: "an open series has no length; stop it instead",
    });
    expect(ok(await ana.patch(uri(third), { open_ended: true }))).toEqual(third);
    expect((await bia.patch(uri(third), { open_ended: false })).status).toBe(404);
    expect((await bia.delete(following(third))).status).toBe(404);
    expect(await members(salary)).toBe(12);

    expect((await ana.delete(following(third))).status).toBe(204);

    await grow(ana);
    expect([await members(salary), await members(salary, true)]).toEqual([2, 0]);
    expect(((await member(ana, salary, 2)).series as Row).open_ended).toBe(false);
  });
});
