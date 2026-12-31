import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { describe, expect, it } from "vitest";

import { type Session, useApp } from "../../../../../test/harness.ts";
import { todaySaoPaulo } from "../../../../shared/today/today.ts";

const { db, send, anotherUser } = useApp();

type Row = Record<string, unknown>;

const CATEGORIES = "/api/categories";
const PINS = "/api/categories/pins";

const find = (categories: Row[], name: string): Row => {
  const found = categories.find((category) => category.name === name);
  if (found === undefined) throw new Error(`no category ${name}`);
  return found;
};

const names = (categories: Row[]): unknown[] => categories.map((category) => category.name);

const idOf = (category: Row): string => String(category.id);

const slug = (problem: Row): string => String(problem.type).replace("urn:soldi:error:", "");

const firstField = (problem: Row): unknown => (problem.errors as Row[] | undefined)?.[0]?.field;

const categoryId = async (user: Session, name: string): Promise<string> =>
  idOf(find(await user.list(CATEGORIES), name));

const colorOf = async (user: Session, name: string): Promise<unknown> => find(await user.list(CATEGORIES), name).color;

const create = (user: Session, body: Row) => user.post(CATEGORIES, body);

const createChild = (user: Session, name: string, kind: string, parentId: string) =>
  user.post(CATEGORIES, { name, kind, parent_id: parentId });

const changeKind = (user: Session, id: string, kind: string) => user.patch(`${CATEGORIES}/${id}`, { kind });

const pinsOf = async (user: Session): Promise<unknown> => {
  const { status, body } = await user.get(PINS);
  expect(status, JSON.stringify(body)).toBe(200);
  return body.category_ids;
};

const openAt = async (user: Session, balance: string, date: string) => {
  const { status, body } = await user.patch("/api/settings", { opening_balance: balance, opening_date: date });
  expect(status, JSON.stringify(body)).toBe(200);
};

const moto = async (user: Session, color: string): Promise<string> => {
  const { status, body } = await create(user, { name: "Moto", kind: "bill", color });
  expect(status, JSON.stringify(body)).toBe(201);
  return idOf(body);
};

const log = async (
  categoryIdValue: string,
  entry: { date: string; amount: string; kind: string; billId?: string; cardId?: string },
): Promise<string> => {
  const { rows } = await db().execute<{ id: string }>(sql`
    INSERT INTO transactions (user_id, date, amount, kind, category_id, recurring_bill_id, card_id)
    SELECT user_id, ${entry.date}::date, ${entry.amount}::numeric, ${entry.kind}, id,
      ${entry.billId ?? null}::uuid, ${entry.cardId ?? null}::uuid
    FROM categories WHERE id = ${categoryIdValue}::uuid RETURNING id`);
  return String(rows[0]?.id);
};

const insertBill = async (categoryIdValue: string, name: string): Promise<string> => {
  const { rows } = await db().execute<{ id: string }>(sql`
    INSERT INTO recurring_bills (user_id, category_id, name, amount, due_day, active_since, auto_paid_through)
    SELECT user_id, id, ${name}, 200, 5, ${todaySaoPaulo()}::date, ${todaySaoPaulo()}::date - 1
    FROM categories WHERE id = ${categoryIdValue}::uuid RETURNING id`);
  return String(rows[0]?.id);
};

const monthView = async (user: Session, month: string): Promise<Row> => {
  const { status, body } = await user.get(`/api/months/${month}`);
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
};

const dayOf = (month: Row, index: number): Row => (month.days as Row[])[index] ?? {};

const balancesOf = (month: Row): unknown[] => (month.days as Row[]).map((day) => day.balance);

const totalsOf = (month: Row): Row => month.totals as Row;

const entryKinds = async (categoryIdValue: string): Promise<string[]> => {
  const { rows } = await db().execute<{ kind: string }>(
    sql`SELECT kind FROM transactions WHERE category_id = ${categoryIdValue}::uuid ORDER BY date`,
  );
  return rows.map((row) => row.kind);
};

const countEntries = async (user: Session): Promise<number> => {
  const economia = await categoryId(user, "Economia");
  const { rows } = await db().execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM transactions
    WHERE user_id = (SELECT user_id FROM categories WHERE id = ${economia}::uuid)`);
  return Number(rows[0]?.count);
};

/** A transaction holding `statement`'s row locks until `releaseOnceWaiting` commits it. */
const holdLock = async (statement: string, id: string): Promise<PoolClient> => {
  const client = await db().$client.connect();
  await client.query("BEGIN");
  await client.query(statement, [id]);
  return client;
};

const releaseOnceWaiting = async (client: PoolClient): Promise<void> => {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    // Another connection: inside the lock's transaction `pg_stat_activity` would stay at its first snapshot.
    const { rows } = await db().execute<{ waiting: number }>(sql`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if ((rows[0]?.waiting ?? 0) >= 1) {
      await client.query("COMMIT");
      client.release();
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await client.query("ROLLBACK");
  client.release();
  throw new Error("no connection waited on the lock");
};

describe("categories routes", () => {
  it("sign_up_seeds_the_default_categories", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body } = await user.get(CATEGORIES);

    expect(status).toBe(200);
    expect(body).toHaveLength(40);
    expect(names(await user.list(CATEGORIES))).not.toContain("Resgate");
    const everything = await user.list(`${CATEGORIES}?include_system=true`);
    const nameOf = (id: unknown): string => String(everything.find((category) => category.id === id)?.name ?? "");
    const tree = everything
      .map((category) => [nameOf(category.parent_id), category.name, category.kind, category.color].join("|"))
      .sort();
    const expected = [
      ["", "Salário", "income", "cat-11"],
      ["", "Extra", "income", "cat-12"],
      ["", "Reembolso", "income", "cat-1"],
      ["", "Resgate", "income", "cat-2"],
      ["", "Alimentação", "daily", "cat-1"],
      ["", "Gasto", "daily", "cat-2"],
      ["", "Transporte", "daily", "cat-3"],
      ["", "Saúde", "bill", "cat-4"],
      ["", "Lazer", "daily", "cat-5"],
      ["", "Casa", "bill", "cat-6"],
      ["", "Educação", "bill", "cat-7"],
      ["", "Veículo", "bill", "cat-8"],
      ["", "Cartão", "bill", "cat-9"],
      ["", "Assinaturas", "bill", "cat-10"],
      ["", "Família", "daily", "cat-12"],
      ["", "Economia", "bill", "cat-13"],
      ["Alimentação", "Mercado", "daily", "cat-1"],
      ["Alimentação", "Comer fora", "daily", "cat-1"],
      ["Alimentação", "iFood", "daily", "cat-1"],
      ["Transporte", "Uber", "daily", "cat-3"],
      ["Transporte", "Combustível", "daily", "cat-3"],
      ["Saúde", "Plano de saúde", "bill", "cat-4"],
      ["Saúde", "Farmácia", "daily", "cat-4"],
      ["Saúde", "Consultas", "daily", "cat-4"],
      ["Lazer", "Viagem", "daily", "cat-5"],
      ["Casa", "Aluguel", "bill", "cat-6"],
      ["Casa", "Financiamento", "bill", "cat-6"],
      ["Casa", "Condomínio", "bill", "cat-6"],
      ["Casa", "Luz", "bill", "cat-6"],
      ["Casa", "Água", "bill", "cat-6"],
      ["Casa", "Internet", "bill", "cat-6"],
      ["Casa", "Gás", "bill", "cat-6"],
      ["Educação", "Escola", "bill", "cat-7"],
      ["Educação", "Cursos", "bill", "cat-7"],
      ["Educação", "Material", "daily", "cat-7"],
      ["Veículo", "Parcela", "bill", "cat-8"],
      ["Veículo", "Seguro", "bill", "cat-8"],
      ["Veículo", "IPVA", "bill", "cat-8"],
      ["Família", "Pets", "daily", "cat-12"],
      ["Família", "Presentes", "daily", "cat-12"],
      ["Família", "Mesada", "bill", "cat-12"],
    ]
      .map((row) => row.join("|"))
      .sort();
    expect(tree).toEqual(expected);
    const salary = find(everything, "Salário");
    expect([salary.icon, salary.is_savings]).toEqual(["briefcase", false]);
    const economia = find(everything, "Economia");
    expect([economia.icon, economia.is_savings, economia.target, economia.deadline]).toEqual([
      "piggy-bank",
      true,
      null,
      null,
    ]);
    const resgate = find(everything, "Resgate");
    expect([resgate.icon, resgate.is_savings]).toEqual(["piggy-bank", true]);
    expect(find(everything, "Combustível").icon).toBe("fuel");
  });

  it("the_savings_categories_are_never_archived_nor_nested", async () => {
    const user = await anotherUser("ana@example.com");
    const everything = await user.list(`${CATEGORIES}?include_system=true`);
    const economia = idOf(find(everything, "Economia"));
    const resgate = idOf(find(everything, "Resgate"));
    const aluguel = await categoryId(user, "Aluguel");
    const extra = await categoryId(user, "Extra");

    for (const id of [economia, resgate]) {
      const { status, body } = await user.delete(`${CATEGORIES}/${id}`);
      expect(status).toBe(422);
      expect(body.type).toBe("urn:soldi:error:savings-category");
    }
    for (const [id, parent] of [
      [economia, aluguel],
      [resgate, extra],
    ]) {
      const { status, body } = await user.patch(`${CATEGORIES}/${id}`, { parent_id: parent });
      expect(status).toBe(422);
      expect(body.type).toBe("urn:soldi:error:savings-category");
    }
    const child = await createChild(user, "Bônus", "income", resgate);
    expect(child.status).toBe(422);
    expect(child.body.type).toBe("urn:soldi:error:savings-category");
    const renamed = await user.patch(`${CATEGORIES}/${economia}`, { name: "Poupança" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.is_savings).toBe(true);
  });

  it("sol140_only_cartao_is_the_card_group_and_it_keeps_its_kind", async () => {
    const user = await anotherUser("ana@example.com");
    const list = await user.list(`${CATEGORIES}?include_system=true`);
    expect(list.filter((category) => category.is_card_group === true).map((category) => category.name)).toEqual([
      "Cartão",
    ]);
    const id = await categoryId(user, "Cartão");
    const { status, body } = await changeKind(user, id, "daily");
    expect(status, JSON.stringify(body)).toBe(422);
    expect(body.type).toBe("urn:soldi:error:kind-locked");
  });

  it("a_cofrinho_is_a_child_of_economia_with_a_target_and_a_deadline", async () => {
    const user = await anotherUser("ana@example.com");
    const economia = await categoryId(user, "Economia");

    const { status, body: reserva } = await create(user, {
      name: "Reserva",
      kind: "bill",
      parent_id: economia,
      target: "10000",
      deadline: "2027-06-30",
    });

    expect(status, JSON.stringify(reserva)).toBe(201);
    expect(reserva.target).toBe("10000.00");
    expect(reserva.deadline).toBe("2027-06-30");
    expect(reserva.is_savings).toBe(false);
    const uri = `${CATEGORIES}/${idOf(reserva)}`;
    const raised = await user.patch(uri, { target: "12000.5" });
    expect(raised.status, JSON.stringify(raised.body)).toBe(200);
    expect([raised.body.target, raised.body.deadline]).toEqual(["12000.50", "2027-06-30"]);
    const cleared = (await user.patch(uri, { target: null, deadline: null })).body;
    expect([cleared.target, cleared.deadline]).toEqual([null, null]);
    for (const target of ["0", "-1", "1.001"]) {
      const { status: refused, body: problem } = await user.patch(uri, { target });
      expect(refused, target).toBe(422);
      expect(firstField(problem), target).toBe("target");
    }
  });

  it("a_deadline_stays_from_2000_to_2100", async () => {
    const user = await anotherUser("ana@example.com");
    const economia = (await user.list("/api/categories")).find((category) => category.name === "Economia");
    const reserva = { name: "Reserva", kind: "bill", parent_id: economia?.id, target: "10" };
    const created = await user.post("/api/categories", { ...reserva, deadline: "2100-12-31" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);

    for (const deadline of ["1999-12-31", "2101-01-01"]) {
      const refused = [
        await user.post("/api/categories", { ...reserva, name: "Viagem", deadline }),
        await user.patch(`/api/categories/${created.body.id}`, { deadline }),
      ];
      for (const { status, body } of refused) {
        expect(status, deadline).toBe(422);
        expect(body.errors, deadline).toMatchObject([{ field: "deadline" }]);
      }
    }
  });

  it("a_stored_deadline_outside_the_range_can_be_sent_back_but_not_replaced_by_another", async () => {
    const user = await anotherUser("ana@example.com");
    const { body: reserva } = await create(user, {
      name: "Reserva",
      kind: "bill",
      parent_id: await categoryId(user, "Economia"),
      target: "10",
    });
    const uri = `${CATEGORIES}/${idOf(reserva)}`;
    for (const stored of ["1999-12-31", "2101-01-01"]) {
      await db().execute(sql`UPDATE categories SET deadline = ${stored}::date WHERE id = ${idOf(reserva)}::uuid`);

      const kept = await user.patch(uri, { target: "20", deadline: stored });
      expect(kept.status, JSON.stringify(kept.body)).toBe(200);
      expect([kept.body.target, kept.body.deadline]).toEqual(["20.00", stored]);
      for (const deadline of ["1999-12-30", "2101-01-02", "2027-02-30"]) {
        const { status, body } = await user.patch(uri, { deadline });
        expect(status, deadline).toBe(422);
        expect(firstField(body), deadline).toBe("deadline");
      }
    }
    expect((await user.patch(uri, { deadline: "2027-06-30" })).body.deadline).toBe("2027-06-30");
  });

  it("a_target_or_a_deadline_outside_economia_is_not_a_cofrinho", async () => {
    const user = await anotherUser("ana@example.com");
    const economia = await categoryId(user, "Economia");
    const cartao = await categoryId(user, "Cartão");

    for (const body of [
      { name: "Viagem", kind: "bill", target: "100" },
      { name: "Viagem", kind: "bill", parent_id: cartao, deadline: "2027-01-31" },
    ]) {
      const { status, body: problem } = await create(user, body);
      expect(status).toBe(422);
      expect(problem.type).toBe("urn:soldi:error:not-a-cofrinho");
    }
    for (const id of [cartao, economia]) {
      const { status, body: problem } = await user.patch(`${CATEGORIES}/${id}`, { target: "100" });
      expect(status).toBe(422);
      expect(problem.type).toBe("urn:soldi:error:not-a-cofrinho");
    }
    const assinaturas = await categoryId(user, "Assinaturas");
    const moved = await user.patch(`${CATEGORIES}/${assinaturas}`, { parent_id: economia, target: "100" });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.target).toBe("100.00");
    const { status, body: problem } = await user.patch(`${CATEGORIES}/${assinaturas}`, { parent_id: null });
    expect(status).toBe(422);
    expect(slug(problem)).toBe("cofrinho-stays");
  });

  it("create_defaults_icon_and_takes_the_next_color", async () => {
    const user = await anotherUser("ana@example.com");

    const { status, body: created } = await create(user, { name: " Freela ", kind: "income" });

    expect(status, JSON.stringify(created)).toBe(201);
    expect(created.name).toBe("Freela");
    expect(created.icon).toBe("circle-dashed");
    expect(created.color).toBe("cat-3");
    const custom = (await create(user, { name: "Academia", kind: "bill", icon: "dumbbell", color: "cat-20" })).body;
    expect([custom.icon, custom.color]).toEqual(["dumbbell", "cat-20"]);
    expect(await user.list(CATEGORIES)).toHaveLength(42);
  });

  it("create_refuses_bad_fields_and_active_duplicates", async () => {
    const user = await anotherUser("ana@example.com");

    for (const [body, field] of [
      [{ name: "", kind: "daily" }, "name"],
      [{ name: "X", kind: "daily", icon: "Bad Icon" }, "icon"],
      [{ name: "X", kind: "daily", color: "#fff" }, "color"],
      [{ name: "X", kind: "savings" }, "kind"],
    ] as const) {
      const { status, body: problem } = await create(user, body);
      expect(status).toBe(422);
      expect(firstField(problem)).toBe(field);
    }

    expect((await create(user, { name: "mercado", kind: "daily" })).status).toBe(409);
    expect((await create(user, { name: "Mercado", kind: "bill" })).status).toBe(201);
  });

  it("patch_renames_and_recolors", async () => {
    const user = await anotherUser("ana@example.com");
    const id = await categoryId(user, "Lazer");

    const { status, body: updated } = await user.patch(`${CATEGORIES}/${id}`, {
      name: "Diversão",
      icon: "party-popper",
      color: "cat-16",
    });

    expect(status, JSON.stringify(updated)).toBe(200);
    expect(updated.name).toBe("Diversão");
    expect(updated.icon).toBe("party-popper");
    expect(updated.color).toBe("cat-16");
    expect(updated.kind).toBe("daily");
    expect((await user.patch(`${CATEGORIES}/${id}`, {})).body).toEqual(updated);
    expect((await user.patch(`${CATEGORIES}/${id}`, { name: " " })).status).toBe(422);
  });

  it("delete_archives_the_category", async () => {
    const user = await anotherUser("ana@example.com");
    const uri = `${CATEGORIES}/${await categoryId(user, "Pets")}`;

    expect((await user.delete(uri)).status).toBe(204);

    expect(await user.list(CATEGORIES)).toHaveLength(39);
    expect((await user.delete(uri)).status).toBe(404);
    expect((await user.patch(uri, { name: "Bichos" })).status).toBe(404);
    expect((await create(user, { name: "Pets", kind: "daily" })).status).toBe(201);
  });

  it("another_users_category_is_not_found", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const id = await categoryId(ana, "Mercado");
    const uri = `${CATEGORIES}/${id}`;

    expect((await bia.patch(uri, { name: "Mine" })).status).toBe(404);
    expect((await bia.delete(uri)).status).toBe(404);
    expect((await bia.list(CATEGORIES)).every((category) => category.id !== id)).toBe(true);
    expect(find(await ana.list(CATEGORIES), "Mercado").id).toBe(id);
  });

  it("a_bad_id_is_a_400_and_no_session_a_401", async () => {
    const user = await anotherUser("ana@example.com");

    expect((await user.delete(`${CATEGORIES}/not-a-uuid`)).status).toBe(400);
    expect((await send({ method: "GET", url: CATEGORIES })).statusCode).toBe(401);
  });

  it("a_bad_id_without_a_body_is_the_url_400_not_the_content_type_one", async () => {
    const user = await anotherUser("ana@example.com");

    const response = await send({
      method: "PATCH",
      url: `${CATEGORIES}/not-a-uuid`,
      headers: { cookie: user.cookie ?? "" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json<{ detail: string }>().detail).toMatch(/^Invalid URL: id: /);
  });

  it("a_subcategory_is_listed_under_its_parent", async () => {
    const user = await anotherUser("ana@example.com");
    const gasto = await categoryId(user, "Gasto");

    const { status, body: moveis } = await createChild(user, "Móveis", "daily", gasto);
    await createChild(user, "Decoração", "daily", gasto);

    expect(status, JSON.stringify(moveis)).toBe(201);
    expect(moveis.parent_id).toBe(gasto);
    const categories = await user.list(CATEGORIES);
    const list = names(categories);
    const at = list.indexOf("Gasto");
    expect(list.slice(at - 1, at + 4)).toEqual(["Presentes", "Gasto", "Decoração", "Móveis", "Lazer"]);
    expect(find(categories, "Gasto").parent_id).toBeNull();
    expect(find(categories, "Decoração").parent_id).toBe(gasto);
  });

  it("subcategories_are_one_level_deep_and_on_their_parents_side", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const moveis = idOf((await createChild(user, "Móveis", "daily", casa)).body);

    const sofa = await createChild(user, "Sofá", "daily", moveis);
    expect(sofa.status).toBe(422);
    expect(sofa.body.type).toBe("urn:soldi:error:nested-subcategory");
    const lazer = await categoryId(user, "Lazer");
    const nested = await user.patch(`${CATEGORIES}/${casa}`, { parent_id: lazer });
    expect(nested.status).toBe(422);
    expect(nested.body.type).toBe("urn:soldi:error:nested-subcategory");

    const salario = await categoryId(user, "Salário");
    const economia = await categoryId(user, "Economia");
    for (const [name, kind, parent] of [
      ["Bônus", "income", casa],
      ["Feira", "daily", salario],
      ["Gás", "bill", salario],
      ["Lanche", "daily", economia],
    ] as const) {
      const { status, body: problem } = await createChild(user, name, kind, parent);
      expect(status, name).toBe(422);
      expect(firstField(problem), name).toBe("parent_id");
    }
    const itself = await user.patch(`${CATEGORIES}/${lazer}`, { parent_id: lazer });
    expect(itself.status).toBe(422);
    expect(firstField(itself.body)).toBe("parent_id");
  });

  it("patch_moves_a_category_under_a_parent_and_null_takes_it_out", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const uri = `${CATEGORIES}/${await categoryId(user, "Pets")}`;

    const moved = await user.patch(uri, { parent_id: casa });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.parent_id).toBe(casa);
    expect((await user.patch(uri, { name: "Bichos" })).body.parent_id).toBe(casa);
    expect((await user.patch(uri, { parent_id: null })).body.parent_id).toBeNull();
    expect((await user.patch(`${CATEGORIES}/${randomUUID()}`, { parent_id: casa })).status).toBe(404);
  });

  it("another_users_category_is_no_parent", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const anasCasa = await categoryId(ana, "Casa");
    const lazer = await categoryId(bia, "Lazer");

    expect((await createChild(bia, "Móveis", "daily", anasCasa)).status).toBe(404);
    expect((await bia.patch(`${CATEGORIES}/${lazer}`, { parent_id: anasCasa })).status).toBe(404);
  });

  it("archiving_a_parent_archives_its_subcategories", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const moveis = idOf((await createChild(user, "Móveis", "daily", casa)).body);

    expect((await user.delete(`${CATEGORIES}/${casa}`)).status).toBe(204);

    const categories = await user.list(CATEGORIES);
    expect(categories).toHaveLength(32);
    expect(names(categories)).not.toContain("Móveis");
    expect((await user.delete(`${CATEGORIES}/${moveis}`)).status).toBe(404);
    expect((await createChild(user, "Móveis", "daily", casa)).status).toBe(404);
  });

  it("a_top_level_color_is_unique_in_its_kind", async () => {
    const user = await anotherUser("ana@example.com");
    const lazer = `${CATEGORIES}/${await categoryId(user, "Lazer")}`;

    const taken = await create(user, { name: "Feira", kind: "daily", color: "cat-1" });
    expect(taken.status).toBe(422);
    expect(slug(taken.body)).toBe("color-taken");
    for (const kind of ["daily", "income"]) {
      const { status, body } = await create(user, { name: "Feira", kind, color: "cat-16" });
      expect(status, JSON.stringify(body)).toBe(201);
    }
    expect((await create(user, { name: "Bar", kind: "daily" })).body.color).toBe("cat-6");
    const same = await user.patch(lazer, { name: "Diversão", color: "cat-5" });
    expect([same.status, same.body.color]).toEqual([200, "cat-5"]);
    const refused = await user.patch(lazer, { color: "cat-1" });
    expect(refused.status).toBe(422);
    expect(slug(refused.body)).toBe("color-taken");
    await user.delete(`${CATEGORIES}/${await categoryId(user, "Gasto")}`);
    const reused = await create(user, { name: "Bichos", kind: "daily", color: "cat-2" });
    expect(reused.status, JSON.stringify(reused.body)).toBe(201);
  });

  it("a_kind_with_all_24_colors_taken_has_no_free_one", async () => {
    const user = await anotherUser("ana@example.com");
    for (const number of [6, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]) {
      const { status, body } = await create(user, { name: `Nova ${number}`, kind: "daily" });
      expect(body.color, String(status)).toBe(`cat-${number}`);
    }

    const full = await create(user, { name: "Mais", kind: "daily" });
    expect(full.status).toBe(422);
    expect(slug(full.body)).toBe("palette-full");
    expect(slug((await create(user, { name: "Mais", kind: "daily", color: "cat-3" })).body)).toBe("color-taken");
    const casa = await categoryId(user, "Casa");
    expect((await createChild(user, "Móveis", "daily", casa)).status).toBe(201);
    expect((await create(user, { name: "Mais", kind: "bill" })).body.color).toBe("cat-1");
  });

  it("a_subcategory_wears_its_parents_color", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-10-01");
    const casa = await categoryId(user, "Casa");
    const economia = await categoryId(user, "Economia");

    const moveis = (await create(user, { name: "Móveis", kind: "daily", parent_id: casa, color: "cat-20" })).body;
    const reserva = (await create(user, { name: "Reserva", kind: "bill", parent_id: economia, color: "cat-1" })).body;
    const sofa = (await createChild(user, "Sofá", "daily", casa)).body;

    expect(moveis.color).toBe("cat-6");
    expect(reserva.color).toBe("cat-13");
    const kept = await user.patch(`${CATEGORIES}/${idOf(moveis)}`, { color: "cat-20" });
    expect([kept.status, kept.body.color]).toEqual([200, "cat-6"]);
    const spent = await log(idOf(sofa), { date: "2026-11-05", amount: "10", kind: "daily" });
    await user.delete(`${CATEGORIES}/${idOf(sofa)}`);
    const recolored = await user.patch(`${CATEGORIES}/${casa}`, { color: "cat-20" });
    expect([recolored.status, recolored.body.color]).toEqual([200, "cat-20"]);
    expect(await colorOf(user, "Móveis")).toBe("cat-20");
    const { rows } = await db().execute<{ color: string }>(sql`
      SELECT c.color FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.id = ${spent}::uuid`);
    expect(rows[0]?.color).toBe("cat-20");
  });

  it("moving_takes_the_parents_color_in_and_a_free_one_out", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const pets = `${CATEGORIES}/${await categoryId(user, "Pets")}`;

    const inside = await user.patch(pets, { parent_id: casa });
    expect([inside.status, inside.body.color]).toEqual([200, "cat-6"]);
    const taken = await user.patch(pets, { parent_id: null, color: "cat-1" });
    expect(taken.status).toBe(422);
    expect(slug(taken.body)).toBe("color-taken");
    const out = await user.patch(pets, { parent_id: null });
    expect([out.status, out.body.color]).toEqual([200, "cat-6"]);
    await user.patch(pets, { parent_id: casa });
    expect((await user.patch(pets, { parent_id: null, color: "cat-22" })).body.color).toBe("cat-22");
  });

  it("a_child_created_while_its_parent_is_recolored_wears_the_new_color", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const recolor = await holdLock("UPDATE categories SET color = 'cat-20' WHERE id::text = $1", casa);

    const [{ status, body: child }] = await Promise.all([
      createChild(user, "Móveis", "daily", casa),
      releaseOnceWaiting(recolor),
    ]);

    expect([status, child.color]).toEqual([201, "cat-20"]);
  });

  it("a_category_moved_under_a_parent_while_it_is_recolored_wears_the_new_color", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const pets = `${CATEGORIES}/${await categoryId(user, "Pets")}`;
    const recolor = await holdLock("UPDATE categories SET color = 'cat-20' WHERE id::text = $1", casa);

    const [{ status, body: moved }] = await Promise.all([
      user.patch(pets, { parent_id: casa }),
      releaseOnceWaiting(recolor),
    ]);

    expect([status, moved.color]).toEqual([200, "cat-20"]);
  });

  it("moving_out_into_a_full_kind_has_no_free_color", async () => {
    const user = await anotherUser("ana@example.com");
    const gasto = await categoryId(user, "Gasto");
    const moveis = idOf((await createChild(user, "Móveis", "daily", gasto)).body);
    for (let number = 1; number <= 17; number += 1) {
      await create(user, { name: `Nova ${number}`, kind: "daily" });
    }

    const { status, body: problem } = await user.patch(`${CATEGORIES}/${moveis}`, { parent_id: null });

    expect(status).toBe(422);
    expect(slug(problem)).toBe("palette-full");
  });

  it("a_daily_subcategory_becomes_bill_alone_and_its_group_takes_a_color_free_in_both", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-01");
    const created = await create(user, { name: "Nubank", kind: "daily", color: "cat-20" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const nubank = idOf(created.body);
    const clube = await create(user, { name: "Clube", kind: "bill", color: "cat-20" });
    expect(clube.status, JSON.stringify(clube.body)).toBe(201);
    const porto = idOf((await createChild(user, "Porto", "daily", nubank)).body);
    await log(nubank, { date: "2026-11-03", amount: "100", kind: "daily" });
    for (const date of ["2026-11-03", "2026-12-03", "2027-01-03"]) {
      await log(porto, { date, amount: "50", kind: "daily" });
    }
    const before = await monthView(user, "2026-11");
    expect(dayOf(before, 2).daily).toBe("150.00");
    expect(totalsOf(before).spent).toBe("150.00");

    const { status, body: moved } = await changeKind(user, porto, "bill");

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.kind).toBe("bill");
    const categories = await user.list(CATEGORIES);
    expect(find(categories, "Nubank").kind).toBe("daily");
    expect(find(categories, "Nubank").color).not.toBe("cat-20");
    expect(moved.color).toBe(find(categories, "Nubank").color);
    expect(find(categories, "Clube").color).toBe("cat-20");
    expect(await entryKinds(nubank)).toEqual(["daily"]);
    expect(await entryKinds(porto)).toEqual(["bill", "bill", "bill"]);
    const november = await monthView(user, "2026-11");
    expect(dayOf(november, 2).daily).toBe("100.00");
    expect(dayOf(november, 2).bills).toBe("50.00");
    expect(balancesOf(november)).toEqual(balancesOf(before));
    expect(november.projected_balance).toBe(before.projected_balance);
    expect(totalsOf(november).spent).toBe("150.00");
    for (const month of ["2026-12", "2027-01"]) {
      const later = await monthView(user, month);
      expect(dayOf(later, 2).daily, month).toBe("0.00");
      expect(dayOf(later, 2).bills, month).toBe("50.00");
    }
  });

  it("a_bill_group_becomes_daily_alone_keeping_a_color_free_in_both", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-01");
    const motoId = await moto(user, "cat-16");
    const parcela = idOf((await createChild(user, "Prestação", "bill", motoId)).body);
    await log(parcela, { date: "2026-11-03", amount: "300", kind: "bill" });
    await log(motoId, { date: "2026-11-04", amount: "80", kind: "bill" });
    expect(totalsOf(await monthView(user, "2026-11")).spent).toBe("380.00");

    const { status, body: moved } = await changeKind(user, motoId, "daily");

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.kind).toBe("daily");
    expect(moved.color).toBe("cat-16");
    const categories = await user.list(CATEGORIES);
    expect(find(categories, "Prestação").kind).toBe("bill");
    expect(find(categories, "Prestação").color).toBe("cat-16");
    expect(await entryKinds(parcela)).toEqual(["bill"]);
    expect(await entryKinds(motoId)).toEqual(["daily"]);
    const november = await monthView(user, "2026-11");
    expect(dayOf(november, 2).bills).toBe("300.00");
    expect(dayOf(november, 3).daily).toBe("80.00");
    expect(totalsOf(november).spent).toBe("380.00");
  });

  it("a_top_level_with_no_free_color_in_the_new_kind_keeps_its_kind_and_entries", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-01");
    const gasto = await categoryId(user, "Gasto");
    await log(gasto, { date: "2026-11-03", amount: "100", kind: "daily" });
    for (let number = 1; number <= 24; number += 1) {
      const { status, body } = await create(user, { name: `Conta ${number}`, kind: "bill" });
      if (status !== 201) {
        expect(slug(body)).toBe("palette-full");
        break;
      }
    }
    expect(totalsOf(await monthView(user, "2026-11")).spent).toBe("100.00");

    const { status, body: problem } = await changeKind(user, gasto, "bill");

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(slug(problem)).toBe("palette-full");
    expect(find(await user.list(CATEGORIES), "Gasto").kind).toBe("daily");
    expect(await entryKinds(gasto)).toEqual(["daily"]);
    const november = await monthView(user, "2026-11");
    expect(dayOf(november, 2).daily).toBe("100.00");
    expect(dayOf(november, 2).bills).toBe("0.00");
    expect(totalsOf(november).spent).toBe("100.00");
  });

  it("a_top_level_alone_takes_the_lowest_color_free_in_its_new_kind_only", async () => {
    const user = await anotherUser("ana@example.com");
    const academia = (await create(user, { name: "Academia", kind: "daily", color: "cat-20" })).body;
    await create(user, { name: "Clube", kind: "bill", color: "cat-20" });

    const { status, body: moved } = await changeKind(user, idOf(academia), "bill");

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.color).toBe("cat-1");
  });

  it("an_archived_category_keeps_its_kind", async () => {
    const user = await anotherUser("ana@example.com");
    const pets = await categoryId(user, "Pets");
    await user.delete(`${CATEGORIES}/${pets}`);

    expect((await changeKind(user, pets, "bill")).status).toBe(404);
  });

  it("a_kind_and_a_color_change_together", async () => {
    const user = await anotherUser("ana@example.com");
    const gasto = `${CATEGORIES}/${await categoryId(user, "Gasto")}`;

    const { status, body: moved } = await user.patch(gasto, { kind: "bill", color: "cat-22" });

    expect(status, JSON.stringify(moved)).toBe(200);
    expect([moved.kind, moved.color]).toEqual(["bill", "cat-22"]);
  });

  it("d28_a_category_with_card_entries_keeps_its_kind", async () => {
    const user = await anotherUser("ana@example.com");
    const gasto = await categoryId(user, "Gasto");
    const cartao = await categoryId(user, "Cartão");
    const { rows } = await db().execute<{ id: string }>(sql`
      INSERT INTO recurring_bills (user_id, category_id, name, closing_day, due_day)
      SELECT user_id, id, 'Porto', 1, 10 FROM categories WHERE id = ${cartao}::uuid RETURNING id`);
    await log(gasto, { date: "2026-11-06", amount: "10", kind: "daily", cardId: String(rows[0]?.id) });

    const { status, body: problem } = await changeKind(user, gasto, "bill");

    expect(status).toBe(422);
    expect(slug(problem)).toBe("category-has-card-entries");
    expect(find(await user.list(CATEGORIES), "Gasto").kind).toBe("daily");
    expect(await entryKinds(gasto)).toEqual(["daily"]);
  });

  it("a_kind_change_runs_before_a_move_under_a_parent", async () => {
    const user = await anotherUser("ana@example.com");
    const economia = await categoryId(user, "Economia");
    const pets = `${CATEGORIES}/${await categoryId(user, "Pets")}`;

    const { status, body: moved } = await user.patch(pets, { kind: "bill", parent_id: economia });

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.kind).toBe("bill");
    expect(moved.parent_id).toBe(economia);
    expect(moved.color).toBe(await colorOf(user, "Economia"));
  });

  it("a_top_level_whose_color_is_taken_in_the_new_kind_takes_a_free_one", async () => {
    const user = await anotherUser("ana@example.com");
    const academia = idOf((await create(user, { name: "Academia", kind: "daily", color: "cat-20" })).body);
    await createChild(user, "Natação", "daily", academia);
    const clube = await create(user, { name: "Clube", kind: "bill", color: "cat-20" });
    expect(clube.status, JSON.stringify(clube.body)).toBe(201);

    const { status, body: moved } = await changeKind(user, academia, "bill");

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.color).not.toBe("cat-20");
    const categories = await user.list(CATEGORIES);
    expect(find(categories, "Natação").kind).toBe("daily");
    expect(find(categories, "Natação").color).toBe(moved.color);
  });

  it("only_a_conta_fixa_on_the_category_keeps_it_from_becoming_daily", async () => {
    const user = await anotherUser("ana@example.com");
    const fies = idOf((await create(user, { name: "Fies", kind: "bill" })).body);
    const parcela = idOf((await createChild(user, "Prestação", "bill", fies)).body);
    const bill = await insertBill(parcela, "Fies");

    const moved = await changeKind(user, fies, "daily");
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const refused = await changeKind(user, parcela, "daily");
    expect(refused.status).toBe(422);
    expect(slug(refused.body)).toBe("category-has-bills");

    await db().execute(sql`UPDATE recurring_bills SET last_month = '2026-01-01' WHERE id = ${bill}::uuid`);
    const paused = await changeKind(user, parcela, "daily");
    expect(paused.status).toBe(422);
    expect(slug(paused.body)).toBe("category-has-bills");
    const luz = await changeKind(user, await categoryId(user, "Luz"), "daily");
    expect(luz.status, JSON.stringify(luz.body)).toBe(200);
  });

  it("sol295_an_archived_card_keeps_its_category_from_becoming_daily", async () => {
    const user = await anotherUser("ana@example.com");
    const group = idOf((await create(user, { name: "Crédito", kind: "bill" })).body);
    const card = await insertBill(group, "C6");
    await db().execute(sql`
      UPDATE recurring_bills SET amount = NULL, closing_day = 3, archived_at = now() WHERE id = ${card}::uuid`);

    const refused = await changeKind(user, group, "daily");

    expect(refused.status).toBe(422);
    expect(slug(refused.body)).toBe("category-has-bills");
  });

  it("savings_and_income_keep_their_kind_and_a_subcategory_changes_its_own", async () => {
    const user = await anotherUser("ana@example.com");
    const economia = await categoryId(user, "Economia");
    const viagem = idOf((await createChild(user, "Viagem", "bill", economia)).body);
    const resgate = idOf(find(await user.list(`${CATEGORIES}?include_system=true`), "Resgate"));
    const alimentacao = await categoryId(user, "Alimentação");
    const feira = idOf((await createChild(user, "Feira", "daily", alimentacao)).body);

    for (const [id, kind] of [
      [economia, "daily"],
      [viagem, "daily"],
      [resgate, "bill"],
      [await categoryId(user, "Salário"), "bill"],
      [alimentacao, "income"],
    ] as const) {
      const { status, body: problem } = await changeKind(user, id, kind);
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(slug(problem)).toBe("kind-locked");
    }
    const moved = await changeKind(user, feira, "bill");
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.kind).toBe("bill");
    const before = find(await user.list(CATEGORIES), "Alimentação");
    const same = await changeKind(user, alimentacao, "daily");
    expect(same.status).toBe(200);
    expect(same.body).toEqual(before);
  });

  it("only_the_categorys_own_name_in_the_new_kind_is_a_conflict", async () => {
    const user = await anotherUser("ana@example.com");
    const aluguel = idOf((await create(user, { name: "aluguel", kind: "daily" })).body);
    const moradia = idOf((await create(user, { name: "Moradia", kind: "daily" })).body);
    const luz = idOf((await createChild(user, "Luz", "daily", moradia)).body);

    for (const [id, name] of [
      [aluguel, "aluguel"],
      [luz, "Luz"],
    ] as const) {
      const { status, body: problem } = await changeKind(user, id, "bill");
      expect(status, JSON.stringify(problem)).toBe(409);
      expect(slug(problem)).toBe("duplicate-name");
      expect(String(problem.detail)).toContain(name);
    }
    const moved = await changeKind(user, moradia, "bill");
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });

  it("another_users_category_keeps_its_kind_and_entries", async () => {
    const ana = await anotherUser("ana@example.com");
    await openAt(ana, "1000", "2026-11-01");
    const moradia = idOf((await create(ana, { name: "Moradia", kind: "daily" })).body);
    await log(moradia, { date: "2026-11-03", amount: "100", kind: "daily" });
    const bia = await anotherUser("bia@example.com");

    expect((await changeKind(bia, moradia, "bill")).status).toBe(404);

    expect(await entryKinds(moradia)).toEqual(["daily"]);
    expect(dayOf(await monthView(ana, "2026-11"), 2).daily).toBe("100.00");
    expect(find(await ana.list(CATEGORIES), "Moradia").kind).toBe("daily");
  });

  it("a_bill_group_takes_a_daily_child_and_moves_to_a_color_free_in_both_kinds", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-10-01");
    const motoId = await moto(user, "cat-1");
    const parcela = await createChild(user, "Prestação", "bill", motoId);
    expect([parcela.status, parcela.body.color]).toEqual([201, "cat-1"]);

    const { status, body: gasolina } = await createChild(user, "Gasolina", "daily", motoId);

    expect(status, JSON.stringify(gasolina)).toBe(201);
    expect(gasolina.color).toBe("cat-11");
    expect(await colorOf(user, "Moto")).toBe("cat-11");
    expect(await colorOf(user, "Prestação")).toBe("cat-11");
    const entry = await user.post("/api/transactions", {
      date: "2026-11-02",
      amount: "10",
      kind: "bill",
      category_id: gasolina.id,
    });
    expect(entry.status).toBe(422);
    expect(firstField(entry.body)).toBe("category_id");
  });

  it("an_entry_logged_while_its_category_changes_kind_sees_the_new_kind", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "1000", "2026-11-01");
    const lazer = await categoryId(user, "Lazer");
    const change = await holdLock("UPDATE categories SET kind = 'bill', color = 'cat-24' WHERE id::text = $1", lazer);

    const [{ status, body: problem }] = await Promise.all([
      user.post("/api/transactions", { date: "2026-11-03", amount: "10", kind: "daily", category_id: lazer }),
      releaseOnceWaiting(change),
    ]);

    expect(status, JSON.stringify(problem)).toBe(422);
  });

  it("a_mixed_group_keeps_its_color_when_no_token_is_free_in_both_kinds", async () => {
    const user = await anotherUser("ana@example.com");
    for (let number = 1; number <= 17; number += 1) {
      await create(user, { name: `Nova ${number}`, kind: "daily" });
    }
    const motoId = await moto(user, "cat-14");

    const { status, body: gasolina } = await createChild(user, "Gasolina", "daily", motoId);

    expect(status, JSON.stringify(gasolina)).toBe(201);
    expect(gasolina.color).toBe("cat-14");
    expect(await colorOf(user, "Moto")).toBe("cat-14");
  });

  it("a_mixed_groups_color_is_taken_in_every_kind_it_shows_in", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = await moto(user, "cat-16");
    expect((await createChild(user, "Gasolina", "daily", motoId)).body.color).toBe("cat-16");

    const created = await create(user, { name: "Feira", kind: "daily", color: "cat-16" });
    expect(created.status).toBe(422);
    expect(slug(created.body)).toBe("color-taken");
    const recolored = await user.patch(`${CATEGORIES}/${motoId}`, { color: "cat-1" });
    expect(recolored.status).toBe(422);
    expect(slug(recolored.body)).toBe("color-taken");
  });

  it("a_daily_category_moves_under_a_bill_group_which_takes_a_color_free_in_both", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = await moto(user, "cat-1");
    await createChild(user, "Prestação", "bill", motoId);
    const combustivel = await categoryId(user, "Combustível");

    const { status, body: moved } = await user.patch(`${CATEGORIES}/${combustivel}`, { parent_id: motoId });

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.parent_id).toBe(motoId);
    expect(moved.color).toBe("cat-11");
    expect(await colorOf(user, "Moto")).toBe("cat-11");
    expect(await colorOf(user, "Prestação")).toBe("cat-11");
  });

  it("a_move_stays_on_its_side_and_only_a_bill_goes_under_economia", async () => {
    const user = await anotherUser("ana@example.com");
    const casa = await categoryId(user, "Casa");
    const lazer = await categoryId(user, "Lazer");
    const salario = await categoryId(user, "Salário");
    const economia = await categoryId(user, "Economia");

    for (const [id, parent] of [
      [salario, casa],
      [lazer, salario],
      [lazer, economia],
    ]) {
      const { status, body: problem } = await user.patch(`${CATEGORIES}/${id}`, { parent_id: parent });
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem), JSON.stringify(problem)).toBe("parent_id");
    }
  });

  it("a_subcategory_moving_out_no_longer_shows_its_old_group_in_its_kind", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = await moto(user, "cat-16");
    const gasolina = idOf((await createChild(user, "Gasolina", "daily", motoId)).body);

    const { status, body: moved } = await user.patch(`${CATEGORIES}/${gasolina}`, { parent_id: null, color: "cat-16" });

    expect(status, JSON.stringify(moved)).toBe(200);
    expect(moved.color).toBe("cat-16");
    expect(await colorOf(user, "Moto")).toBe("cat-16");
  });

  it("an_archived_daily_subcategory_does_not_keep_its_bill_group_in_daily", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = await moto(user, "cat-16");
    const gasolina = idOf((await createChild(user, "Gasolina", "daily", motoId)).body);
    expect((await user.delete(`${CATEGORIES}/${gasolina}`)).status).toBe(204);

    const { status, body: feira } = await create(user, { name: "Feira", kind: "daily", color: "cat-16" });

    expect(status, JSON.stringify(feira)).toBe(201);
    expect(feira.color).toBe("cat-16");
  });

  it("p4_a_cofrinho_keeps_its_note_when_a_move_out_of_economia_is_refused", async () => {
    const user = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const economia = await categoryId(user, "Economia");
    const mercado = await categoryId(user, "Mercado");
    const noteOf = async (id: string): Promise<string | null> => {
      const { rows } = await db().execute<{ note: string | null }>(
        sql`SELECT note FROM categories WHERE id = ${id}::uuid`,
      );
      return rows[0]?.note ?? null;
    };

    const created = await create(user, {
      name: "Troca de Carro",
      kind: "bill",
      parent_id: economia,
      note: "  Início após a Reserva.  ",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const carro = idOf(created.body);
    const uri = `${CATEGORIES}/${carro}`;
    expect(await noteOf(carro)).toBe("Início após a Reserva.");

    const long = await user.patch(uri, { note: "a".repeat(141) });
    expect(long.status).toBe(422);
    expect(firstField(long.body)).toBe("note");
    expect((await user.patch(uri, { note: "é".repeat(140) })).status).toBe(200);
    expect(await noteOf(carro)).toBe("é".repeat(140));
    expect((await user.patch(uri, { note: null })).status).toBe(200);
    expect(await noteOf(carro)).toBeNull();

    for (const id of [mercado, economia]) {
      const { status, body: problem } = await user.patch(`${CATEGORIES}/${id}`, { note: "x" });
      expect(status).toBe(422);
      expect(problem.type).toBe("urn:soldi:error:not-a-cofrinho");
    }
    const outside = await create(user, { name: "Viagem", kind: "bill", note: "x" });
    expect(outside.status).toBe(422);
    expect(outside.body.type).toBe("urn:soldi:error:not-a-cofrinho");

    await user.patch(uri, { note: "Plano" });
    expect(await noteOf(carro)).toBe("Plano");
    expect((await user.patch(uri, { parent_id: null })).status).toBe(422);
    expect(await noteOf(carro)).toBe("Plano");

    expect((await bia.patch(uri, { note: "dela" })).status).toBe(404);
  });

  it("p9_pins_round_trip_in_order", async () => {
    const user = await anotherUser("ana@example.com");
    expect(await pinsOf(user)).toEqual([]);
    const ids = [
      await categoryId(user, "Saúde"),
      await categoryId(user, "Alimentação"),
      await categoryId(user, "Salário"),
    ];

    const { status, body } = await user.put(PINS, { category_ids: ids });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toEqual({ category_ids: ids });
    expect(await pinsOf(user)).toEqual(ids);

    const reordered = [ids[2], ids[0]];
    await user.put(PINS, { category_ids: reordered });
    expect(await pinsOf(user)).toEqual(reordered);
    expect((await user.put(PINS, { category_ids: [] })).status).toBe(200);
    expect(await pinsOf(user)).toEqual([]);
  });

  it("p9_put_refuses_bad_lists", async () => {
    const user = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const lazer = await categoryId(user, "Lazer");
    const saude = await categoryId(user, "Saúde");
    await user.put(PINS, { category_ids: [saude] });
    const resgate = idOf(find(await user.list(`${CATEGORIES}?include_system=true`), "Resgate"));
    const archived = idOf((await create(user, { name: "Moto", kind: "bill" })).body);
    await user.delete(`${CATEGORIES}/${archived}`);
    const many = Array.from({ length: 25 }, () => randomUUID());

    for (const [ids, message] of [
      [many, "must have at most 24 ids"],
      [[lazer, lazer], "must not repeat an id"],
      [[lazer, await categoryId(user, "Mercado")], "must be your active top-level categories"],
      [[lazer, archived], "must be your active top-level categories"],
      [[lazer, resgate], "must be your active top-level categories"],
      [[lazer, await categoryId(bia, "Casa")], "must be your active top-level categories"],
    ] as const) {
      const { status, body: problem } = await user.put(PINS, { category_ids: ids });
      expect(status, JSON.stringify(ids)).toBe(422);
      expect(problem.errors).toEqual([{ field: "category_ids", message }]);
    }
    expect(await pinsOf(user)).toEqual([saude]);
  });

  it("p9_pins_are_per_user", async () => {
    const ana = await anotherUser("ana@example.com");
    const bia = await anotherUser("bia@example.com");
    const anaCasa = await categoryId(ana, "Casa");
    const biaLazer = await categoryId(bia, "Lazer");

    await ana.put(PINS, { category_ids: [anaCasa] });
    await bia.put(PINS, { category_ids: [biaLazer] });
    await bia.put(PINS, { category_ids: [] });

    expect(await pinsOf(ana)).toEqual([anaCasa]);
    expect(await pinsOf(bia)).toEqual([]);
  });

  it("p9_an_archived_pin_drops_out_and_a_new_order_still_saves", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = idOf((await create(user, { name: "Moto", kind: "bill" })).body);
    const casa = await categoryId(user, "Casa");
    const lazer = await categoryId(user, "Lazer");
    await user.put(PINS, { category_ids: [motoId, casa] });

    await user.delete(`${CATEGORIES}/${motoId}`);
    expect(await pinsOf(user)).toEqual([casa]);

    const { status, body } = await user.put(PINS, { category_ids: [lazer, casa] });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(await pinsOf(user)).toEqual([lazer, casa]);
  });

  it("p9_a_pin_moved_under_a_parent_drops_out", async () => {
    const user = await anotherUser("ana@example.com");
    const motoId = idOf((await create(user, { name: "Moto", kind: "bill" })).body);
    const casa = await categoryId(user, "Casa");
    await user.put(PINS, { category_ids: [motoId, casa] });

    const { status, body } = await user.patch(`${CATEGORIES}/${motoId}`, { parent_id: casa });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(await pinsOf(user)).toEqual([casa]);
  });

  it("p9_pins_need_a_session", async () => {
    expect((await send({ method: "GET", url: PINS })).statusCode).toBe(401);
    expect((await send({ method: "PUT", url: PINS, payload: { category_ids: [] } })).statusCode).toBe(401);
  });

  it("sol140_the_card_group_stays_top_level", async () => {
    const user = await anotherUser("ana@example.com");
    const cardGroup = await categoryId(user, "Cartão");
    for (const parent of ["Casa", "Economia"]) {
      const parentId = await categoryId(user, parent);

      const { status, body: problem } = await user.patch(`${CATEGORIES}/${cardGroup}`, { parent_id: parentId });

      expect(status, JSON.stringify(problem)).toBe(422);
      expect(firstField(problem)).toBe("parent_id");
    }
    expect(find(await user.list(CATEGORIES), "Cartão").parent_id).toBeNull();
  });

  it("sol193_a_cofrinho_stays_under_economia", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-01");
    const bia = await anotherUser("bia@example.com");
    const economia = await categoryId(user, "Economia");
    const lazer = await categoryId(user, "Lazer");
    const viagem = idOf((await createChild(user, "Viagem", "bill", economia)).body);
    const uri = `${CATEGORIES}/${viagem}`;
    await log(viagem, { date: "2026-11-03", amount: "1000", kind: "bill" });

    for (const parentId of [null, lazer]) {
      const { status, body: problem } = await user.patch(uri, { parent_id: parentId, name: "Férias" });
      expect(status, JSON.stringify(problem)).toBe(422);
      expect(slug(problem)).toBe("cofrinho-stays");
    }
    expect(find(await user.list(CATEGORIES), "Viagem").parent_id).toBe(economia);

    const renamed = await user.patch(uri, { parent_id: economia, name: "Férias" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.name).toBe("Férias");
    const raised = await user.patch(uri, { target: "5000" });
    expect(raised.status, JSON.stringify(raised.body)).toBe(200);
    expect([raised.body.target, raised.body.parent_id]).toEqual(["5000.00", economia]);

    expect((await bia.patch(uri, { parent_id: null })).status).toBe(404);
  });

  it("sol193_a_category_with_entries_never_becomes_a_cofrinho", async () => {
    const user = await anotherUser("ana@example.com");
    await openAt(user, "0", "2026-11-01");
    const bia = await anotherUser("bia@example.com");
    const economia = await categoryId(user, "Economia");
    const garagem = idOf((await create(user, { name: "Garagem", kind: "bill" })).body);
    const clube = idOf((await create(user, { name: "Clube", kind: "bill" })).body);
    await log(garagem, { date: "2026-11-05", amount: "1500", kind: "bill" });

    const refused = await user.patch(`${CATEGORIES}/${garagem}`, { parent_id: economia });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(slug(refused.body)).toBe("category-has-entries");
    expect(find(await user.list(CATEGORIES), "Garagem").parent_id).toBeNull();

    const clubeUri = `${CATEGORIES}/${clube}`;
    expect((await bia.patch(clubeUri, { parent_id: economia })).status).toBe(404);
    const moved = await user.patch(clubeUri, { parent_id: economia });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(find(await user.list(CATEGORIES), "Clube").parent_id).toBe(economia);
  });
});

/** `tests/cofrinhos.rs`, D57. */
describe("deleting a cofrinho", () => {
  const firstOf = (day: string): string => `${day.slice(0, 8)}01`;
  const nextMonth = (day: string): string => {
    const [year = 0, month = 0] = day.split("-").map(Number);
    return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  };

  const setup = async () => {
    const user = await anotherUser("ana@example.com");
    const today = todaySaoPaulo();
    await openAt(user, "0", firstOf(today));
    const economia = await categoryId(user, "Economia");
    const reserva = await create(user, {
      name: "Reserva",
      kind: "bill",
      parent_id: economia,
      target: "10000",
      deadline: "2027-06-30",
    });
    expect(reserva.status, JSON.stringify(reserva.body)).toBe(201);
    const viagem = await create(user, { name: "Viagem", kind: "bill", parent_id: economia, target: "100" });
    expect(viagem.status, JSON.stringify(viagem.body)).toBe(201);
    return { user, today, reserva: idOf(reserva.body), viagem: idOf(viagem.body) };
  };

  const deposit = (cofrinho: string, date: string, amount: string) => log(cofrinho, { date, amount, kind: "bill" });

  const withdraw = async (user: Session, cofrinho: string, date: string, amount: string) => {
    const { status, body } = await user.post(`/api/cofrinhos/${cofrinho}/withdraw`, { date, amount });
    expect(status, JSON.stringify(body)).toBe(201);
  };

  const dayBalance = async (user: Session, date: string): Promise<unknown> =>
    ((await monthView(user, date.slice(0, 7))).days as Row[]).find((day) => day.date === date)?.balance;

  const movements = async (cofrinho: string): Promise<number> => {
    const { rows } = await db().execute<{ count: number }>(sql`
      SELECT count(*)::int AS count FROM transactions
      WHERE category_id = ${cofrinho}::uuid OR cofrinho_id = ${cofrinho}::uuid`);
    return Number(rows[0]?.count);
  };

  it("a_cofrinho_with_money_is_archived_only_once_empty", async () => {
    const { user, today, reserva, viagem } = await setup();
    await deposit(reserva, today, "40");

    const { status, body: problem } = await user.delete(`${CATEGORIES}/${reserva}`);
    expect(status).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:cofrinho-not-empty");
    await withdraw(user, reserva, today, "40");

    expect((await user.delete(`${CATEGORIES}/${reserva}`)).status).toBe(204);
    expect((await user.delete(`${CATEGORIES}/${viagem}`)).status).toBe(204);
    const economia = await categoryId(user, "Economia");
    expect((await user.list(CATEGORIES)).filter((category) => category.parent_id === economia)).toEqual([]);
  });

  it("deleting_a_cofrinho_erases_its_deposit_and_resgate_and_keeps_the_balance", async () => {
    const { user, today, reserva } = await setup();
    await log(await categoryId(user, "Salário"), { date: today, amount: "1000", kind: "income" });
    await deposit(reserva, today, "300");
    expect(await dayBalance(user, today)).toBe("700.00");
    await withdraw(user, reserva, today, "300");
    expect(await countEntries(user)).toBe(3);
    const resgateDay = await dayBalance(user, today);

    expect((await user.delete(`${CATEGORIES}/${reserva}`)).status).toBe(204);

    const { rows } = await db().execute<{ amount: string }>(sql`
      SELECT amount FROM transactions
      WHERE user_id = (SELECT user_id FROM categories WHERE id = ${reserva}::uuid)`);
    expect(rows.map((row) => row.amount)).toEqual(["1000.00"]);
    expect(await countEntries(user)).toBe(1);
    expect(await dayBalance(user, today)).toBe(resgateDay);
  });

  it("a_re_pointed_conta_fixa_with_payments_in_the_cofrinho_blocks_until_it_is_deleted", async () => {
    const { user, today, reserva } = await setup();
    const bill = await insertBill(reserva, "Guardar");
    await log(reserva, { date: today, amount: "200", kind: "bill", billId: bill });
    await withdraw(user, reserva, today, "200");
    const aluguel = await categoryId(user, "Aluguel");
    await db().execute(sql`UPDATE recurring_bills SET category_id = ${aluguel}::uuid WHERE id = ${bill}::uuid`);

    const { status, body: problem } = await user.delete(`${CATEGORIES}/${reserva}`);

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:cofrinho-has-bill");
    expect(await countEntries(user)).toBe(2);

    await db().execute(sql`UPDATE recurring_bills SET archived_at = now() WHERE id = ${bill}::uuid`);
    expect((await user.delete(`${CATEGORIES}/${reserva}`)).status).toBe(204);

    expect(await countEntries(user)).toBe(0);
    const month = await monthView(user, today.slice(0, 7));
    expect((month.bills_of_month as Row[]).every((row) => row.bill_id !== bill)).toBe(true);
  });

  it("a_conta_fixa_on_the_cofrinho_blocks_the_delete", async () => {
    const { user, today, reserva } = await setup();
    const bill = await insertBill(reserva, "Guardar");
    await deposit(reserva, today, "50");
    await withdraw(user, reserva, today, "50");

    const { status, body: problem } = await user.delete(`${CATEGORIES}/${reserva}`);

    expect(status, JSON.stringify(problem)).toBe(422);
    expect(problem.type).toBe("urn:soldi:error:cofrinho-has-bill");
    expect(await countEntries(user)).toBe(2);
    const { rows } = await db().execute<{ archived: boolean }>(
      sql`SELECT archived_at IS NOT NULL AS archived FROM recurring_bills WHERE id = ${bill}::uuid`,
    );
    expect(rows[0]?.archived).toBe(false);
    expect(names(await user.list(CATEGORIES))).toContain("Reserva");
  });

  it("a_future_deposit_is_erased_too", async () => {
    const { user, today, viagem } = await setup();
    await deposit(viagem, nextMonth(today), "80");
    expect(await movements(viagem)).toBe(1);

    expect((await user.delete(`${CATEGORIES}/${viagem}`)).status).toBe(204);

    expect(await movements(viagem)).toBe(0);
  });

  it("deleting_a_cofrinho_leaves_another_users_rows_alone", async () => {
    const { user, today, reserva } = await setup();
    const bia = await anotherUser("bia@example.com");
    await openAt(bia, "0", firstOf(today));
    await deposit(await categoryId(bia, "Economia"), today, "10");
    await deposit(reserva, today, "40");
    await withdraw(user, reserva, today, "40");
    expect((await bia.delete(`${CATEGORIES}/${reserva}`)).status).toBe(404);
    expect(await countEntries(user)).toBe(2);

    expect((await user.delete(`${CATEGORIES}/${reserva}`)).status).toBe(204);

    expect(await countEntries(user)).toBe(0);
    expect(await countEntries(bia)).toBe(1);
  });
});

describe("ids", () => {
  it("ids_take_the_simple_braced_and_urn_forms", async () => {
    const user = await anotherUser("ana@example.com");
    const gasto = await categoryId(user, "Gasto");

    const { status, body: moveis } = await createChild(user, "Móveis", "daily", `{${gasto.toUpperCase()}}`);
    const simple = await user.patch(`${CATEGORIES}/${idOf(moveis).replaceAll("-", "")}`, { name: "Sofás" });
    const urn = await user.patch(`${CATEGORIES}/URN:UUID:${idOf(moveis)}`, { name: "Mesas" });

    expect(status, JSON.stringify(moveis)).toBe(201);
    expect(moveis.parent_id).toBe(gasto);
    expect(simple.status, JSON.stringify(simple.body)).toBe(200);
    expect(urn.status, JSON.stringify(urn.body)).toBe(200);
    expect(urn.body.id).toBe(idOf(moveis));
  });
});

describe("account ceilings", () => {
  const fillArchived = async (parentId: string | null, wanted: number) => {
    await db().execute(sql`
      INSERT INTO categories (user_id, name, kind, icon, color, parent_id, archived_at)
      SELECT users.id, 'Antiga ' || number, 'bill', 'tag', 'cat-1', ${parentId}::uuid, now()
      FROM users CROSS JOIN generate_series(1, ${wanted} - (
        SELECT count(*)::int FROM categories
        WHERE ${parentId}::uuid IS NULL OR parent_id = ${parentId}::uuid)) AS number`);
  };

  const expectOneRefused = (answers: { status: number; body: Row }[], rule: string, detail: string) => {
    expect(answers.map(({ status }) => status).sort(), JSON.stringify(answers)).toEqual([201, 422]);
    const refused = answers.find(({ status }) => status === 422)?.body ?? {};
    expect(slug(refused)).toBe(rule);
    expect(refused.detail).toBe(detail);
  };

  it("an_account_holds_500_categories_archived_included_even_under_parallel_creates", async () => {
    const user = await anotherUser("ana@example.com");
    const [home, health] = [await categoryId(user, "Casa"), await categoryId(user, "Saúde")];
    await fillArchived(null, 499);

    expectOneRefused(
      await Promise.all([createChild(user, "Garagem", "bill", home), createChild(user, "Dentista", "bill", health)]),
      "category-limit",
      "Sua conta chegou ao limite de 500 categorias e subcategorias, contando as arquivadas.",
    );
  });

  it("an_account_holds_100_cofrinhos_archived_included_whether_created_or_moved_in", async () => {
    const user = await anotherUser("ana@example.com");
    const savings = await categoryId(user, "Economia");
    const { body: renovation } = await createChild(user, "Reforma", "bill", await categoryId(user, "Casa"));
    await fillArchived(savings, 99);
    const detail = "Sua conta chegou ao limite de 100 cofrinhos, contando os arquivados.";

    expectOneRefused(
      await Promise.all([createChild(user, "Reserva", "bill", savings), createChild(user, "Moto", "bill", savings)]),
      "cofrinho-limit",
      detail,
    );
    const moved = await user.patch(`${CATEGORIES}/${idOf(renovation)}`, { parent_id: savings });
    expect(moved.status, JSON.stringify(moved.body)).toBe(422);
    expect(slug(moved.body)).toBe("cofrinho-limit");
  });
});
