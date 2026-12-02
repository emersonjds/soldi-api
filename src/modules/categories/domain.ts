import { AppError, rejectNul, trim } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import type { Category, CategoryKind } from "./schemas.ts";

/** D43: the seeded name of the account's card group. */
export const CARD_GROUP = "Cartão";

export const DEFAULT_ICON = "circle-dashed";

const TOKENS = 24;

export const MAX_PINS = 24;

/** D29: the owner's standard; top-levels with a fixed color, unique across all outflow. */
const TOPS: [string, CategoryKind, string, string][] = [
  ["Salário", "income", "briefcase", "cat-11"],
  ["Extra", "income", "sparkles", "cat-12"],
  ["Reembolso", "income", "undo-2", "cat-1"],
  ["Alimentação", "daily", "utensils", "cat-1"],
  ["Gasto", "daily", "wallet", "cat-2"],
  ["Transporte", "daily", "bus", "cat-3"],
  ["Saúde", "bill", "heart-pulse", "cat-4"],
  ["Lazer", "daily", "gamepad-2", "cat-5"],
  ["Casa", "bill", "home", "cat-6"],
  ["Educação", "bill", "graduation-cap", "cat-7"],
  ["Veículo", "bill", "car", "cat-8"],
  [CARD_GROUP, "bill", "credit-card", "cat-9"],
  ["Assinaturas", "bill", "repeat", "cat-10"],
  ["Família", "daily", "users", "cat-12"],
];

/** Subcategories by parent name; they wear the parent's color. */
const CHILDREN: [string, string, CategoryKind, string][] = [
  ["Alimentação", "Mercado", "daily", "shopping-cart"],
  ["Alimentação", "Comer fora", "daily", "utensils-crossed"],
  ["Alimentação", "iFood", "daily", "bike"],
  ["Transporte", "Uber", "daily", "car-taxi-front"],
  ["Transporte", "Combustível", "daily", "fuel"],
  ["Saúde", "Plano de saúde", "bill", "shield-plus"],
  ["Saúde", "Farmácia", "daily", "pill"],
  ["Saúde", "Consultas", "daily", "stethoscope"],
  ["Lazer", "Viagem", "daily", "plane"],
  ["Casa", "Aluguel", "bill", "key-round"],
  ["Casa", "Financiamento", "bill", "landmark"],
  ["Casa", "Condomínio", "bill", "building-2"],
  ["Casa", "Luz", "bill", "zap"],
  ["Casa", "Água", "bill", "droplets"],
  ["Casa", "Internet", "bill", "wifi"],
  ["Casa", "Gás", "bill", "flame"],
  ["Educação", "Escola", "bill", "school"],
  ["Educação", "Cursos", "bill", "book-open"],
  ["Educação", "Material", "daily", "pencil"],
  ["Veículo", "Parcela", "bill", "receipt"],
  ["Veículo", "Seguro", "bill", "shield"],
  ["Veículo", "IPVA", "bill", "file-text"],
  ["Família", "Pets", "daily", "paw-print"],
  ["Família", "Presentes", "daily", "gift"],
  ["Família", "Mesada", "bill", "hand-coins"],
];

/** The savings categories (SOL-20), seeded after the top-levels. */
const SAVINGS: [string, CategoryKind, string][] = [
  ["Economia", "bill", "cat-13"],
  ["Resgate", "income", "cat-2"],
];

export type Seed = {
  name: string;
  kind: CategoryKind;
  icon: string;
  color: string;
  is_savings: boolean;
  is_card_group: boolean;
  parent: string | null;
};

/** The top-levels, the savings ones, then the subcategories in their parent's color. */
export const defaults = (): Seed[] => {
  const top = (name: string, kind: CategoryKind, icon: string, color: string, isSavings: boolean): Seed => ({
    name,
    kind,
    icon,
    color,
    is_savings: isSavings,
    is_card_group: name === CARD_GROUP,
    parent: null,
  });
  return [
    ...TOPS.map(([name, kind, icon, color]) => top(name, kind, icon, color, false)),
    ...SAVINGS.map(([name, kind, color]) => top(name, kind, "piggy-bank", color, true)),
    ...CHILDREN.map(([parent, name, kind, icon]) => ({
      name,
      kind,
      icon,
      color: TOPS.find(([topName]) => topName === parent)?.[3] ?? "",
      is_savings: false,
      is_card_group: false,
      parent,
    })),
  ];
};

export const colorTaken = (): AppError =>
  AppError.rule("color-taken", "Another active category of this kind has this color.");

export const lowestFreeColor = (taken: string[]): string | undefined =>
  Array.from({ length: TOKENS }, (_, index) => `cat-${index + 1}`).find((color) => !taken.includes(color));

/**
 * The color of a top-level category given the colors other active top-levels of its kind hold: `requested` when
 * free, the lowest free token when none is requested.
 */
export const pickColor = (requested: string | undefined, taken: string[]): string => {
  if (requested !== undefined) {
    if (!taken.includes(requested)) return requested;
    throw colorTaken();
  }
  const lowest = lowestFreeColor(taken);
  if (lowest === undefined) {
    throw AppError.rule("palette-full", "All 24 colors are in use in this kind; archive one or make it a subcategory.");
  }
  return lowest;
};

export const checkName = (name: string): string => {
  rejectNul("name", name);
  const trimmed = trim(name);
  if (trimmed === "" || [...trimmed].length > 50) throw AppError.invalid("name", "must have 1 to 50 characters");
  return trimmed;
};

/** A lucide name: lowercase words of letters and digits joined by single hyphens. */
export const checkIcon = (icon: string): void => {
  if (icon.length > 50 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(icon)) {
    throw AppError.invalid("icon", "must be a lucide icon name");
  }
};

export const checkColor = (color: string): void => {
  const number = Number(color.replace(/^cat-/, ""));
  if (!(color.startsWith("cat-") && number >= 1 && number <= TOKENS && color === `cat-${number}`)) {
    throw AppError.invalid("color", "must be one of cat-1 to cat-24");
  }
};

const savingsCategory = (): AppError =>
  AppError.rule("savings-category", "Economia and Resgate are never archived and never subcategories.");

/**
 * `parent` may hold the category `id` (none when creating) of `kind`: a top-level category on the same side (income
 * or outflow, D26), `Economia` only for bills, not itself, and only when `id` has no subcategories of its own.
 */
export const checkParent = (
  id: string | undefined,
  kind: CategoryKind,
  hasChildren: boolean,
  parent: Category,
): void => {
  if (parent.is_savings && parent.kind === "income") throw savingsCategory();
  const sameSide = (parent.kind === "income") === (kind === "income");
  const cofrinhoOk = !parent.is_savings || kind === "bill";
  if (!sameSide || !cofrinhoOk) {
    throw AppError.invalid(
      "parent_id",
      "must be on the same side (income or outflow), and only a Saída goes under Economia",
    );
  }
  if (id === parent.id) throw AppError.invalid("parent_id", "must be another category");
  if (hasChildren || parent.parent_id !== null) {
    throw AppError.rule("nested-subcategory", "A subcategory cannot have subcategories.");
  }
};

/** `Economia` and `Resgate` stay top-level and active. */
export const checkNotSavings = (category: Category): void => {
  if (category.is_savings) throw savingsCategory();
};

/** A cofrinho is a subcategory of `Economia`. */
export const isCofrinhoParent = (parent: Category | undefined): boolean =>
  parent?.is_savings === true && parent.kind === "bill";

/** D59: a cofrinho keeps `Economia` as its parent. `parent` is its current parent. */
export const checkCofrinhoStays = (parent: Category | undefined): void => {
  if (isCofrinhoParent(parent)) throw AppError.rule("cofrinho-stays", "A cofrinho stays under Economia.");
};

/** D43: the card group stays a top-level group, so a card never lands under `Economia`. */
export const checkNotCardGroup = (category: Category): void => {
  if (category.is_card_group) throw AppError.invalid("parent_id", "Cartão stays a top-level group");
};

/**
 * A category, top-level or subcategory, moves between `daily` and `bill`; `Economia`, its cofrinhos, the card group
 * and the income categories, `Resgate` included, keep their kind. `parent` is the category's parent.
 */
export const checkKindChange = (category: Category, parent: Category | undefined, kind: CategoryKind): void => {
  if (
    category.is_savings ||
    category.is_card_group ||
    isCofrinhoParent(parent) ||
    category.kind === "income" ||
    kind === "income"
  ) {
    throw AppError.rule(
      "kind-locked",
      "Economia, its cofrinhos, Cartão, Resgate and income categories keep their kind.",
    );
  }
};

export const duplicateName = (kind: CategoryKind, name: string): AppError =>
  AppError.conflict("duplicate-name", `An active ${kind} category named ${name} already exists.`);

export const categoryHasBills = (): AppError =>
  AppError.rule("category-has-bills", "An active conta fixa uses this category; it cannot become daily.");

export const categoryHasCardEntries = (): AppError =>
  AppError.rule(
    "category-has-card-entries",
    "Entries on a card use this category; only a Diário entry goes on a card.",
  );

/** `target`, `deadline` and a `note` are set only on a cofrinho; a target is money greater than zero. */
export const checkGoal = (cofrinho: boolean, target: string | null, deadline: string | null, note: boolean): void => {
  if (target !== null) {
    if (new Money(target).lte(0)) throw AppError.invalid("target", "must be greater than zero");
    checkMoney("target", target);
  }
  if (!cofrinho && (target !== null || deadline !== null || note)) {
    throw AppError.rule("not-a-cofrinho", "Only a subcategory of Economia has a target, a deadline or a note.");
  }
};

export const checkPins = (ids: string[]): void => {
  if (ids.length > MAX_PINS) throw AppError.invalid("category_ids", "must have at most 24 ids");
  if (new Set(ids).size < ids.length) throw AppError.invalid("category_ids", "must not repeat an id");
};

export const notPinnable = (): AppError => AppError.invalid("category_ids", "must be your active top-level categories");
