import { describe, expect, it } from "vitest";

import { parseEnv } from "../../env.ts";

const databaseUrl = "postgres://soldi:soldi@127.0.0.1:5442/soldi";

describe("parseEnv", () => {
  it("requires DATABASE_URL", () => {
    expect(() => parseEnv({})).toThrow();
  });

  it("defaults PORT to 8080", () => {
    expect(parseEnv({ DATABASE_URL: databaseUrl }).PORT).toBe(8080);
  });

  it("coerces PORT to a number", () => {
    expect(parseEnv({ DATABASE_URL: databaseUrl, PORT: "3000" }).PORT).toBe(3000);
  });

  it("rejects a non-numeric PORT", () => {
    expect(() => parseEnv({ DATABASE_URL: databaseUrl, PORT: "eighty" })).toThrow();
  });

  it("takes an optional owner address and trims it", () => {
    expect(parseEnv({ DATABASE_URL: databaseUrl }).SOLDI_OWNER_EMAIL).toBeUndefined();
    expect(parseEnv({ DATABASE_URL: databaseUrl, SOLDI_OWNER_EMAIL: " owner@example.com " }).SOLDI_OWNER_EMAIL).toBe(
      "owner@example.com",
    );
  });
});
