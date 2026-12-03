/** SOL-233: pt-BR order, accents and case ignored. */
export const byName = new Intl.Collator("pt-BR", { sensitivity: "base" }).compare;

/** By code unit, for ids and keys that are not names. */
export const byText = (left: string, right: string): number => Number(left > right) - Number(left < right);
