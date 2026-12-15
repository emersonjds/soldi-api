import { afterEach, describe, expect, it, vi } from "vitest";

import { useApp } from "../../../../../test/harness.ts";
import { buildApp } from "../../../../app.ts";
import { createDatabase } from "../../../../shared/db/client.ts";

const { send, anotherUser } = useApp();

const PUBLIC_STATS = "/api/stats/public";
const FIVE_MINUTES = 5 * 60 * 1000;

const publicStats = () => send({ method: "GET", url: PUBLIC_STATS });

describe("GET /api/stats/public", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts every account without a session", async () => {
    await anotherUser("ana@example.com");
    await anotherUser("bia@example.com");
    await anotherUser("caio@example.com");

    const response = await publicStats();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ people: 3 });
  });

  it("lets browsers and caches keep the answer for five minutes", async () => {
    const response = await publicStats();

    expect(response.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("counts again only after five minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await anotherUser("ana@example.com");
    expect((await publicStats()).json()).toEqual({ people: 1 });

    await anotherUser("bia@example.com");
    vi.setSystemTime(Date.now() + FIVE_MINUTES - 1);
    expect((await publicStats()).json()).toEqual({ people: 1 });

    vi.setSystemTime(Date.now() + 1);
    expect((await publicStats()).json()).toEqual({ people: 2 });
  });

  it("answers 503 problem when the count fails", async () => {
    const { db, pool } = createDatabase("postgres://soldi:soldi@127.0.0.1:1/soldi");
    const app = await buildApp({ db, version: "test" });

    const response = await app.inject({ method: "GET", url: PUBLIC_STATS });
    await app.close();
    await pool.end();

    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toBe("application/problem+json");
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});
