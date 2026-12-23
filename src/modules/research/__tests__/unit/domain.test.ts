import { describe, expect, it } from "vitest";

import { type Audience, publishSpending } from "../../domain.ts";

const sharesOf = (people: number[], audience: Audience = "public") =>
  publishSpending(
    people.map((count, band) => ({ category: "Mercado", band, people: count })),
    audience,
  ).flatMap(({ bands }) => bands.map(({ share }) => share));

describe("publishSpending", () => {
  it("rounds_each_share_to_whole_5_percent_steps", () => {
    expect(sharesOf([100, 110, 120, 130, 540])).toEqual([10, 10, 10, 15, 55]);
  });

  it("suppresses_every_band_under_the_minimum", () => {
    expect(sharesOf([100, 49, 100, 0, 200])).toEqual([20, "suppressed", 20, "suppressed", 45]);
  });

  it("suppresses_the_smallest_remaining_band_beside_a_single_suppressed_one", () => {
    expect(sharesOf([300, 49, 60, 100, 200])).toEqual([40, "suppressed", "suppressed", 15, 30]);
  });

  it("leaves_out_a_category_with_no_band_to_publish", () => {
    expect(sharesOf([49, 49, 49, 49, 49])).toEqual([]);
  });

  it("leaves_out_a_category_whose_spenders_all_but_share_one_band", () => {
    expect(sharesOf([50, 0, 0, 0, 0])).toEqual([]);
    expect(sharesOf([980, 10, 10, 0, 0])).toEqual([]);
    expect(sharesOf([970, 15, 15, 0, 0])).toEqual([95, "suppressed", "suppressed", "suppressed", "suppressed"]);
  });

  it("asks_for_1000_people_a_band_when_the_audience_has_a_customer_base", () => {
    expect(sharesOf([1000, 1000, 999, 999, 0], "customer-base")).toEqual([
      25,
      25,
      "suppressed",
      "suppressed",
      "suppressed",
    ]);
  });

  it("publishes_nothing_to_an_unknown_audience", () => {
    for (const unknownAudience of ['"everyone"', '"toString"', "1", "null"]) {
      expect(sharesOf([5000, 5000, 5000, 5000, 5000], JSON.parse(unknownAudience))).toEqual([]);
    }
  });
});
