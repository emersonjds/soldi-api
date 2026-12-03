import { describe, expect, it } from "vitest";

import { byName } from "../../text.ts";

describe("byName", () => {
  it("names_sort_the_portuguese_way_ignoring_accents_and_case", () => {
    expect(["Zebra", "Ônibus", "Banco", "Água"].sort(byName)).toEqual(["Água", "Banco", "Ônibus", "Zebra"]);
  });

  it("accent_or_case_variants_tie", () => {
    expect([byName("Água", "agua"), byName("ÔNIBUS", "onibus"), byName("Banco", "banco")]).toEqual([0, 0, 0]);
  });
});
