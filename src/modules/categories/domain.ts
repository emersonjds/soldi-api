import { AppError, rejectNul, trim } from "../../shared/http/problem.ts";
import { checkMoney, Money } from "../../shared/money/money.ts";
import { isPlannableDate, PLANNABLE_DATE } from "../../shared/today/today.ts";
import type { Category, CategoryKind } from "./schemas.ts";

/** D43 */
export const CARD_GROUP = "Cartão";

export const DEFAULT_ICON = "circle-dashed";

const TOKENS = 24;

export const MAX_PINS = 24;

/** D29: colors unique across all outflow. */
const TOPS: Pick<Seed, "name" | "kind" | "icon" | "color">[] = [
  { name: "Salário", kind: "income", icon: "briefcase", color: "cat-11" },
  { name: "Extra", kind: "income", icon: "sparkles", color: "cat-12" },
  { name: "Reembolso", kind: "income", icon: "undo-2", color: "cat-1" },
  { name: "Alimentação", kind: "daily", icon: "utensils", color: "cat-1" },
  { name: "Gasto", kind: "daily", icon: "wallet", color: "cat-2" },
  { name: "Transporte", kind: "daily", icon: "bus", color: "cat-3" },
  { name: "Saúde", kind: "bill", icon: "heart-pulse", color: "cat-4" },
  { name: "Lazer", kind: "daily", icon: "gamepad-2", color: "cat-5" },
  { name: "Casa", kind: "bill", icon: "home", color: "cat-6" },
  { name: "Educação", kind: "bill", icon: "graduation-cap", color: "cat-7" },
  { name: "Veículo", kind: "bill", icon: "car", color: "cat-8" },
  { name: CARD_GROUP, kind: "bill", icon: "credit-card", color: "cat-9" },
  { name: "Assinaturas", kind: "bill", icon: "repeat", color: "cat-10" },
  { name: "Família", kind: "daily", icon: "users", color: "cat-12" },
];

const CHILDREN: (Pick<Seed, "name" | "kind" | "icon"> & { parent: string })[] = [
  { parent: "Alimentação", name: "Mercado", kind: "daily", icon: "shopping-cart" },
  { parent: "Alimentação", name: "Comer fora", kind: "daily", icon: "utensils-crossed" },
  { parent: "Alimentação", name: "iFood", kind: "daily", icon: "bike" },
  { parent: "Transporte", name: "Uber", kind: "daily", icon: "car-taxi-front" },
  { parent: "Transporte", name: "Combustível", kind: "daily", icon: "fuel" },
  { parent: "Saúde", name: "Plano de saúde", kind: "bill", icon: "shield-plus" },
  { parent: "Saúde", name: "Farmácia", kind: "daily", icon: "pill" },
  { parent: "Saúde", name: "Consultas", kind: "daily", icon: "stethoscope" },
  { parent: "Lazer", name: "Viagem", kind: "daily", icon: "plane" },
  { parent: "Casa", name: "Aluguel", kind: "bill", icon: "key-round" },
  { parent: "Casa", name: "Financiamento", kind: "bill", icon: "landmark" },
  { parent: "Casa", name: "Condomínio", kind: "bill", icon: "building-2" },
  { parent: "Casa", name: "Luz", kind: "bill", icon: "zap" },
  { parent: "Casa", name: "Água", kind: "bill", icon: "droplets" },
  { parent: "Casa", name: "Internet", kind: "bill", icon: "wifi" },
  { parent: "Casa", name: "Gás", kind: "bill", icon: "flame" },
  { parent: "Educação", name: "Escola", kind: "bill", icon: "school" },
  { parent: "Educação", name: "Cursos", kind: "bill", icon: "book-open" },
  { parent: "Educação", name: "Material", kind: "daily", icon: "pencil" },
  { parent: "Veículo", name: "Parcela", kind: "bill", icon: "receipt" },
  { parent: "Veículo", name: "Seguro", kind: "bill", icon: "shield" },
  { parent: "Veículo", name: "IPVA", kind: "bill", icon: "file-text" },
  { parent: "Família", name: "Pets", kind: "daily", icon: "paw-print" },
  { parent: "Família", name: "Presentes", kind: "daily", icon: "gift" },
  { parent: "Família", name: "Mesada", kind: "bill", icon: "hand-coins" },
];

/** SOL-20 */
const SAVINGS: Pick<Seed, "name" | "kind" | "color">[] = [
  { name: "Economia", kind: "bill", color: "cat-13" },
  { name: "Resgate", kind: "income", color: "cat-2" },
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

const colorOf = (parent: string): string => {
  const top = TOPS.find((candidate) => candidate.name === parent);
  if (top === undefined) throw new Error(`seed parent "${parent}" is not a top-level`);
  return top.color;
};

const seed = ({
  is_savings = false,
  parent = null,
  ...fields
}: Pick<Seed, "name" | "kind" | "icon" | "color"> & Partial<Pick<Seed, "is_savings" | "parent">>): Seed => ({
  ...fields,
  is_savings,
  is_card_group: parent === null && fields.name === CARD_GROUP,
  parent,
});

export const defaults = (): Seed[] => [
  ...TOPS.map((top) => seed(top)),
  ...SAVINGS.map((saving) => seed({ ...saving, icon: "piggy-bank", is_savings: true })),
  ...CHILDREN.map((child) => seed({ ...child, color: colorOf(child.parent) })),
];

export const colorTaken = (): AppError =>
  AppError.rule("color-taken", "Another active category of this kind has this color.");

export const lowestFreeColor = (taken: string[]): string | undefined =>
  Array.from({ length: TOKENS }, (_, index) => `cat-${index + 1}`).find((color) => !taken.includes(color));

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

/** D26 */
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

const MAX_CATEGORIES = 500;
const MAX_COFRINHOS = 100;

export type Held = { categories: number; cofrinhos: number };

/** Archived ones count, and so does the one just written. */
export const checkCategoryRoom = (held: Held): void => {
  if (held.categories > MAX_CATEGORIES) {
    throw AppError.rule(
      "category-limit",
      "Sua conta chegou ao limite de 500 categorias e subcategorias, contando as arquivadas.",
    );
  }
};

export const checkCofrinhoRoom = (held: Held): void => {
  if (held.cofrinhos > MAX_COFRINHOS) {
    throw AppError.rule("cofrinho-limit", "Sua conta chegou ao limite de 100 cofrinhos, contando os arquivados.");
  }
};

export const checkNotSavings = (category: Category): void => {
  if (category.is_savings) throw savingsCategory();
};

export const isCofrinhoParent = (parent: Category | undefined): boolean =>
  parent?.is_savings === true && parent.kind === "bill";

/** D59 */
export const checkCofrinhoStays = (parent: Category | undefined): void => {
  if (isCofrinhoParent(parent)) throw AppError.rule("cofrinho-stays", "A cofrinho stays under Economia.");
};

/** D43: a card never lands under `Economia`. */
export const checkNotCardGroup = (category: Category): void => {
  if (category.is_card_group) throw AppError.invalid("parent_id", "Cartão stays a top-level group");
};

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

export const checkGoal = ({
  isCofrinho,
  target,
  deadline,
  hasNote,
}: {
  isCofrinho: boolean;
  target: string | null;
  deadline: string | null;
  hasNote: boolean;
}): void => {
  if (target !== null) {
    if (new Money(target).lte(0)) throw AppError.invalid("target", "must be greater than zero");
    checkMoney("target", target);
  }
  if (!isCofrinho && (target !== null || deadline !== null || hasNote)) {
    throw AppError.rule("not-a-cofrinho", "Only a subcategory of Economia has a target, a deadline or a note.");
  }
};

/** A deadline stored before the range existed can be sent back unchanged. */
export const checkDeadlineChange = (stored: string | null, deadline: string): void => {
  if (deadline !== stored && !isPlannableDate(deadline)) throw AppError.invalid("deadline", PLANNABLE_DATE);
};

export const checkPins = (ids: string[]): void => {
  if (ids.length > MAX_PINS) throw AppError.invalid("category_ids", "must have at most 24 ids");
  if (new Set(ids).size < ids.length) throw AppError.invalid("category_ids", "must not repeat an id");
};

export const notPinnable = (): AppError => AppError.invalid("category_ids", "must be your active top-level categories");
