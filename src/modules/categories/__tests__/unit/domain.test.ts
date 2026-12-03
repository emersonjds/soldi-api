import { describe, expect, it } from "vitest";

import { AppError } from "../../../../shared/http/problem.ts";
import {
  CARD_GROUP,
  checkColor,
  checkGoal,
  checkIcon,
  checkKindChange,
  checkName,
  checkNotSavings,
  checkParent,
  checkPins,
  defaults,
  isCofrinhoParent,
  pickColor,
} from "../../domain.ts";
import type { Category, CategoryKind } from "../../schemas.ts";

const failure = (run: () => unknown): AppError => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
};

const field = (run: () => unknown): string => failure(run).problem.errors?.[0]?.field ?? "";
const slug = (run: () => unknown): string => failure(run).problem.type.replace("urn:soldi:error:", "");

const idOf = (number: number): string => `00000000-0000-0000-0000-${String(number).padStart(12, "0")}`;

const category = (id: number, kind: CategoryKind, parentId: number | null): Category => ({
  id: idOf(id),
  name: "Casa",
  kind,
  icon: "sofa",
  color: "cat-1",
  parent_id: parentId === null ? null : idOf(parentId),
  is_savings: false,
  is_card_group: false,
  target: null,
  deadline: null,
});

const tokens = (numbers: number[]): string[] => numbers.map((number) => `cat-${number}`);

describe("categories domain", () => {
  it("the_defaults_are_the_owners_standard", () => {
    const seeds = defaults();
    expect(seeds).toHaveLength(41);
    expect(seeds.filter((seed) => seed.parent === null)).toHaveLength(16);
    const outflow = seeds.filter((seed) => seed.parent === null && seed.kind !== "income").map((seed) => seed.color);
    expect(new Set(outflow).size, "outflow top-levels share a color").toBe(outflow.length);
    expect(outflow).not.toContain("cat-11");
    for (const seed of seeds) {
      expect(() => checkIcon(seed.icon), seed.icon).not.toThrow();
      if (seed.parent !== null) {
        const top = seeds.find((each) => each.name === seed.parent && each.parent === null);
        expect(seed.color, seed.name).toBe(top?.color);
        expect(top?.is_savings).toBe(false);
      }
    }
    expect(seeds.filter((seed) => seed.parent === "Veículo").map((seed) => seed.name)).toEqual([
      "Parcela",
      "Seguro",
      "IPVA",
    ]);
    expect([seeds[0]?.name, seeds[0]?.icon, seeds[0]?.color]).toEqual(["Salário", "briefcase", "cat-11"]);
    expect(
      seeds.filter((seed) => seed.is_savings).map((seed) => [seed.name, seed.kind, seed.icon, seed.color]),
    ).toEqual([
      ["Economia", "bill", "piggy-bank", "cat-13"],
      ["Resgate", "income", "piggy-bank", "cat-2"],
    ]);
  });

  it("the_seeded_rows_keep_their_order_and_fields", () => {
    const rows = defaults().map((seed) =>
      [seed.parent, seed.name, seed.kind, seed.icon, seed.color, seed.is_savings, seed.is_card_group].join(" | "),
    );
    expect(rows).toMatchInlineSnapshot(`
      [
        " | Salário | income | briefcase | cat-11 | false | false",
        " | Extra | income | sparkles | cat-12 | false | false",
        " | Reembolso | income | undo-2 | cat-1 | false | false",
        " | Alimentação | daily | utensils | cat-1 | false | false",
        " | Gasto | daily | wallet | cat-2 | false | false",
        " | Transporte | daily | bus | cat-3 | false | false",
        " | Saúde | bill | heart-pulse | cat-4 | false | false",
        " | Lazer | daily | gamepad-2 | cat-5 | false | false",
        " | Casa | bill | home | cat-6 | false | false",
        " | Educação | bill | graduation-cap | cat-7 | false | false",
        " | Veículo | bill | car | cat-8 | false | false",
        " | Cartão | bill | credit-card | cat-9 | false | true",
        " | Assinaturas | bill | repeat | cat-10 | false | false",
        " | Família | daily | users | cat-12 | false | false",
        " | Economia | bill | piggy-bank | cat-13 | true | false",
        " | Resgate | income | piggy-bank | cat-2 | true | false",
        "Alimentação | Mercado | daily | shopping-cart | cat-1 | false | false",
        "Alimentação | Comer fora | daily | utensils-crossed | cat-1 | false | false",
        "Alimentação | iFood | daily | bike | cat-1 | false | false",
        "Transporte | Uber | daily | car-taxi-front | cat-3 | false | false",
        "Transporte | Combustível | daily | fuel | cat-3 | false | false",
        "Saúde | Plano de saúde | bill | shield-plus | cat-4 | false | false",
        "Saúde | Farmácia | daily | pill | cat-4 | false | false",
        "Saúde | Consultas | daily | stethoscope | cat-4 | false | false",
        "Lazer | Viagem | daily | plane | cat-5 | false | false",
        "Casa | Aluguel | bill | key-round | cat-6 | false | false",
        "Casa | Financiamento | bill | landmark | cat-6 | false | false",
        "Casa | Condomínio | bill | building-2 | cat-6 | false | false",
        "Casa | Luz | bill | zap | cat-6 | false | false",
        "Casa | Água | bill | droplets | cat-6 | false | false",
        "Casa | Internet | bill | wifi | cat-6 | false | false",
        "Casa | Gás | bill | flame | cat-6 | false | false",
        "Educação | Escola | bill | school | cat-7 | false | false",
        "Educação | Cursos | bill | book-open | cat-7 | false | false",
        "Educação | Material | daily | pencil | cat-7 | false | false",
        "Veículo | Parcela | bill | receipt | cat-8 | false | false",
        "Veículo | Seguro | bill | shield | cat-8 | false | false",
        "Veículo | IPVA | bill | file-text | cat-8 | false | false",
        "Família | Pets | daily | paw-print | cat-12 | false | false",
        "Família | Presentes | daily | gift | cat-12 | false | false",
        "Família | Mesada | bill | hand-coins | cat-12 | false | false",
      ]
    `);
  });

  it("only_a_cofrinho_has_a_positive_target_or_a_deadline", () => {
    const economia = { ...category(1, "bill", null), is_savings: true };
    const resgate = { ...category(2, "income", null), is_savings: true };
    const deadline = "2027-06-30";

    expect(isCofrinhoParent(economia)).toBe(true);
    expect(isCofrinhoParent(resgate)).toBe(false);
    expect(isCofrinhoParent(undefined)).toBe(false);
    expect(() => checkGoal({ isCofrinho: true, target: "10000.00", deadline, hasNote: false })).not.toThrow();
    expect(() => checkGoal({ isCofrinho: false, target: null, deadline: null, hasNote: false })).not.toThrow();
    expect(slug(() => checkGoal({ isCofrinho: false, target: null, deadline, hasNote: false }))).toBe("not-a-cofrinho");
    expect(slug(() => checkGoal({ isCofrinho: false, target: "1", deadline: null, hasNote: false }))).toBe(
      "not-a-cofrinho",
    );
    for (const target of ["0", "-1", "1.001"]) {
      expect(field(() => checkGoal({ isCofrinho: true, target, deadline: null, hasNote: false }))).toBe("target");
    }
    expect(slug(() => checkNotSavings(economia))).toBe("savings-category");
    expect(slug(() => checkParent(undefined, "income", false, resgate))).toBe("savings-category");
    expect(() => checkNotSavings(category(3, "daily", null))).not.toThrow();
    expect(slug(() => checkGoal({ isCofrinho: false, target: null, deadline: null, hasNote: true }))).toBe(
      "not-a-cofrinho",
    );
    expect(() => checkGoal({ isCofrinho: true, target: null, deadline: null, hasNote: true })).not.toThrow();
  });

  it("a_top_level_color_is_free_in_its_kind", () => {
    const full = tokens(Array.from({ length: 24 }, (_, index) => index + 1));

    expect(pickColor(undefined, [])).toBe("cat-1");
    expect(pickColor(undefined, tokens([1, 3]))).toBe("cat-2");
    expect(pickColor(undefined, full.slice(0, 23))).toBe("cat-24");
    expect(pickColor("cat-4", tokens([1, 3]))).toBe("cat-4");
    expect(slug(() => pickColor("cat-3", tokens([1, 3])))).toBe("color-taken");
    expect(slug(() => pickColor(undefined, full))).toBe("palette-full");
    expect(slug(() => pickColor("cat-9", full))).toBe("color-taken");
  });

  it("names_are_trimmed_and_bounded", () => {
    expect(checkName(" Mercado  ")).toBe("Mercado");
    expect(field(() => checkName("   "))).toBe("name");
    expect(checkName("\ufeff")).toBe("\ufeff");
    expect(checkName("\u0085Mercado\u0085")).toBe("Mercado");
    expect(() => checkName("x".repeat(50))).not.toThrow();
    expect(() => checkName("x".repeat(51))).toThrow(AppError);
    expect(() => checkName("a\0")).toThrow(AppError);
  });

  it("icons_are_lucide_style_names", () => {
    for (const icon of ["home", "heart-pulse", "gamepad-2", "undo-2"]) {
      expect(() => checkIcon(icon), icon).not.toThrow();
    }
    for (const icon of ["", "Home", "a b", "-x", "x-", "x--y", "<svg>"]) {
      expect(
        field(() => checkIcon(icon)),
        icon,
      ).toBe("icon");
    }
    expect(() => checkIcon("a".repeat(51))).toThrow(AppError);
  });

  it("a_parent_is_another_top_level_category", () => {
    const casa = category(1, "daily", null);

    expect(() => checkParent(undefined, "daily", false, casa)).not.toThrow();
    expect(() => checkParent(idOf(2), "daily", false, casa)).not.toThrow();
    expect(field(() => checkParent(idOf(1), "daily", false, casa))).toBe("parent_id");
  });

  it("a_group_holds_both_outflow_kinds_but_never_income_and_economia_only_bills", () => {
    const veiculo = category(1, "bill", null);
    expect(() => checkParent(undefined, "daily", false, veiculo)).not.toThrow();
    expect(() => checkParent(undefined, "bill", false, veiculo)).not.toThrow();
    expect(field(() => checkParent(undefined, "income", false, veiculo))).toBe("parent_id");
    const salario = category(2, "income", null);
    expect(field(() => checkParent(undefined, "daily", false, salario))).toBe("parent_id");
    const economia = { ...category(3, "bill", null), is_savings: true };
    expect(field(() => checkParent(undefined, "daily", false, economia))).toBe("parent_id");
    expect(() => checkParent(undefined, "bill", false, economia)).not.toThrow();
  });

  it("subcategories_are_one_level_deep", () => {
    const luz = category(2, "daily", 1);
    const casa = category(1, "daily", null);

    expect(slug(() => checkParent(undefined, "daily", false, luz))).toBe("nested-subcategory");
    expect(slug(() => checkParent(idOf(3), "daily", true, casa))).toBe("nested-subcategory");
  });

  it("colors_are_the_twenty_four_tokens", () => {
    for (const color of ["cat-1", "cat-9", "cat-10", "cat-13", "cat-24"]) {
      expect(() => checkColor(color), color).not.toThrow();
    }
    for (const color of ["cat-0", "cat-25", "cat-01", "#ff0000", "cat-", "cat-x"]) {
      expect(
        field(() => checkColor(color)),
        color,
      ).toBe("color");
    }
  });

  it("a_daily_or_bill_category_changes_kind_top_level_or_not", () => {
    const casa = category(1, "daily", null);
    expect(() => checkKindChange(casa, undefined, "bill")).not.toThrow();
    const feira = category(5, "daily", 1);
    expect(() => checkKindChange(feira, casa, "bill")).not.toThrow();
    const economia = { ...category(2, "bill", null), is_savings: true };
    const cofrinho = category(3, "bill", 2);
    const salario = category(4, "income", null);
    const cases: [Category, Category | undefined, CategoryKind][] = [
      [economia, undefined, "daily"],
      [cofrinho, economia, "daily"],
      [salario, undefined, "bill"],
      [casa, undefined, "income"],
    ];
    for (const [changed, parent, kind] of cases) {
      expect(slug(() => checkKindChange(changed, parent, kind))).toBe("kind-locked");
    }
  });

  it("the_card_group_keeps_its_kind", () => {
    const cartao = { ...category(1, "bill", null), is_card_group: true };
    expect(slug(() => checkKindChange(cartao, undefined, "daily"))).toBe("kind-locked");
    expect(
      defaults()
        .filter((seed) => seed.is_card_group)
        .map((seed) => [seed.name, seed.kind, seed.parent]),
    ).toEqual([[CARD_GROUP, "bill", null]]);
  });

  it("pins_are_at_most_24_distinct_ids", () => {
    const ids = Array.from({ length: 25 }, (_, index) => idOf(index));
    expect(() => checkPins(ids.slice(0, 24))).not.toThrow();
    expect(failure(() => checkPins(ids)).problem.errors).toEqual([
      { field: "category_ids", message: "must have at most 24 ids" },
    ]);
    expect(failure(() => checkPins([idOf(1), idOf(1)])).problem.errors).toEqual([
      { field: "category_ids", message: "must not repeat an id" },
    ]);
  });
});
