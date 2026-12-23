import { defaults } from "../categories/domain.ts";

/** D65: distinct people a published band holds at least. */
const MINIMUM_PEOPLE = { public: 50, "customer-base": 1000 };

/** `customer-base`: the reader has customers of its own to compare the figures with. */
export type Audience = keyof typeof MINIMUM_PEOPLE;

/** BRL: each one ends a band and starts the next. */
export const BAND_LIMITS = ["100", "500", "1000", "3000"];

/** The categories of a new account that can hold Gastos (D54). */
export const PUBLISHABLE = defaults().filter((seed) => seed.kind !== "income" && !seed.is_savings);

export type BandCount = { category: string; band: number; people: number };

export type SpendingBand = { from: string; below: string | null; share: number | "suppressed" };

export type SpendingGroup = { category: string; bands: SpendingBand[] };

const STEP = 5;

const sharesOf = (people: number[], minimum: number): SpendingBand["share"][] => {
  const total = people.reduce((sum, count) => sum + count, 0);
  const publishable = people.filter((count) => count >= minimum);
  // A single suppressed band is what is left of 100%.
  const hidden = people.length - publishable.length === 1 ? people.indexOf(Math.min(...publishable)) : undefined;
  const shares = people.map((count, band) =>
    count >= minimum && band !== hidden ? Math.round((count * 100) / total / STEP) * STEP : "suppressed",
  );
  // 100 tells the band of every spender.
  return shares.includes(100) ? shares.map(() => "suppressed") : shares;
};

/** D65: share of a category's spenders per band; a category with every band suppressed is left out. */
export const publishSpending = (counts: BandCount[], audience: Audience): SpendingGroup[] =>
  PUBLISHABLE.map(({ name }) => {
    const people = [...BAND_LIMITS, null].map(
      (_, band) => counts.find((count) => count.category === name && count.band === band)?.people ?? 0,
    );
    const bands = sharesOf(people, MINIMUM_PEOPLE[audience]).map((share, band) => ({
      from: BAND_LIMITS[band - 1] ?? "0",
      below: BAND_LIMITS[band] ?? null,
      share,
    }));
    return { category: name, bands };
  }).filter(({ bands }) => bands.some(({ share }) => share !== "suppressed"));
