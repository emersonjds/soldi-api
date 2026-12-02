import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import packageJson from "../../../../../package.json" with { type: "json" };
import { buildApp } from "../../../../app.ts";
import { createDatabase } from "../../../db/client.ts";
import { spendsWriteBudget } from "../../extract.ts";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://soldi:soldi@127.0.0.1:5442/soldi";

const pagesPolicy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self'; " +
  "connect-src 'self' https://*.ingest.sentry.io https://*.ingest.us.sentry.io; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const jsonPolicy = "default-src 'none'; frame-ancestors 'none'";

describe("app", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
  });

  const buildTestApp = async () => {
    const { db, pool } = createDatabase(databaseUrl);
    const app = await buildApp({ db, version: packageJson.version });
    cleanups.push(async () => {
      await app.close();
      await pool.end();
    });
    return app;
  };

  it("unknown_routes_are_problem_json_404", async () => {
    const response = await (await buildTestApp()).inject({ method: "GET", url: "/api/nothing" });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toBe("application/problem+json");
  });

  it("responses_carry_the_security_headers", async () => {
    const app = await buildTestApp();
    for (const [url, policy] of [
      ["/api/health", jsonPolicy],
      ["/api/docs/", pagesPolicy],
    ] as const) {
      const { headers } = await app.inject({ method: "GET", url });

      expect(headers["x-content-type-options"], url).toBe("nosniff");
      expect(headers["x-frame-options"], url).toBe("DENY");
      expect(headers["referrer-policy"], url).toBe("strict-origin-when-cross-origin");
      expect(headers["strict-transport-security"], url).toBeDefined();
      expect(headers["content-security-policy"], url).toBe(policy);
      expect(headers["permissions-policy"], url).toBe(
        "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
      );
    }
  });

  it("the_contract_and_its_docs_are_served", async () => {
    const app = await buildTestApp();
    const spec = await app.inject({ method: "GET", url: "/api/openapi.json" });
    const docs = await app.inject({ method: "GET", url: "/api/docs/" });

    expect(spec.statusCode).toBe(200);
    expect(spec.json<{ info: { title: string } }>().info.title).toBe("soldi");
    expect(docs.statusCode).toBe(200);
    expect(docs.headers["content-type"]).toContain("text/html");
  });

  it("recovery writes skip the write budget and other writes spend it", () => {
    expect(spendsWriteBudget("POST", "/api/auth/sign-out")).toBe(false);
    expect(spendsWriteBudget("POST", "/api/auth/sign-out-everywhere")).toBe(false);
    expect(spendsWriteBudget("POST", "/api/me/password")).toBe(false);
    expect(spendsWriteBudget("DELETE", "/api/me")).toBe(false);
    expect(spendsWriteBudget("GET", "/api/transactions")).toBe(false);
    expect(spendsWriteBudget("HEAD", "/api/me")).toBe(false);
    expect(spendsWriteBudget("POST", "/api/me")).toBe(true);
    expect(spendsWriteBudget("DELETE", "/api/me/password")).toBe(true);
    expect(spendsWriteBudget("PATCH", "/api/categories/1")).toBe(true);
  });

  it("www hosts are redirected to the bare host with the same path", async () => {
    const response = await (await buildTestApp()).inject({
      method: "GET",
      url: "/api/health?x=1",
      headers: { host: "www.soldi.app" },
    });

    expect(response.statusCode).toBe(308);
    expect(response.headers.location).toBe("https://soldi.app/api/health?x=1");
    expect(response.headers["x-frame-options"]).toBe("DENY");
  });

  it("a request slower than the timeout answers 503", async () => {
    const app = await buildTestApp();
    app.get("/test/slow", { handlerTimeout: 20 }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { late: true };
    });

    const response = await app.inject({ method: "GET", url: "/test/slow" });

    expect(response.statusCode).toBe(503);
    expect(response.body).toBe("");
  });

  it("responses are compressed when the client accepts it", async () => {
    const response = await (await buildTestApp()).inject({
      method: "GET",
      url: "/api/openapi.json",
      headers: { "accept-encoding": "gzip" },
    });

    expect(response.headers["content-encoding"]).toBe("gzip");
  });

  it("malformed request bodies are 400 problems", async () => {
    const app = await buildTestApp();
    app.post("/test/body", { schema: { body: z.strictObject({ email: z.string() }) } }, async () => ({}));
    const post = (payload: string, contentType = "application/json") =>
      app.inject({ method: "POST", url: "/test/body", payload, headers: { "content-type": contentType } });

    const syntax = await post("{");
    const empty = await post("");
    const mediaType = await post("email=a", "text/plain");
    const tooLarge = await post(JSON.stringify({ email: "a".repeat(2 * 1024 * 1024) }));

    expect(syntax.statusCode).toBe(400);
    expect(syntax.headers["content-type"]).toBe("application/problem+json");
    expect(syntax.json()).toEqual({
      type: "urn:soldi:error:bad-request",
      title: "Malformed request",
      status: 400,
      detail: "Failed to parse the request body as JSON",
    });
    expect(empty.json<{ detail: string }>().detail).toBe("Failed to parse the request body as JSON");
    expect(mediaType.statusCode).toBe(400);
    expect(mediaType.json<{ detail: string }>().detail).toBe("Expected request with `Content-Type: application/json`");
    expect(tooLarge.statusCode).toBe(400);
    expect(tooLarge.json<{ detail: string }>().detail).toBe("Failed to buffer the request body: length limit exceeded");
  });

  it("a body of the wrong shape is a 422 naming the top-level key", async () => {
    const app = await buildTestApp();
    app.post("/test/body", { schema: { body: z.strictObject({ email: z.string() }) } }, async () => ({}));

    const response = await app.inject({ method: "POST", url: "/test/body", payload: { email: "a", role: "admin" } });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      type: "urn:soldi:error:validation",
      title: "Invalid input",
      status: 422,
      errors: [{ field: "role" }],
    });
  });

  it("unparsable path and query parameters are 400 problems", async () => {
    const app = await buildTestApp();
    app.get(
      "/test/items/:id",
      { schema: { params: z.object({ id: z.uuid() }), querystring: z.object({ month: z.string() }) } },
      async () => ({}),
    );

    const path = await app.inject({ method: "GET", url: "/test/items/abc?month=2026-11" });
    const query = await app.inject({ method: "GET", url: "/test/items/2d1f3c4e-0000-4000-8000-000000000000" });

    expect(path.statusCode).toBe(400);
    expect(path.json<{ detail: string }>().detail).toMatch(/^Invalid URL: id: /);
    expect(query.statusCode).toBe(400);
    expect(query.json<{ detail: string }>().detail).toMatch(/^Failed to deserialize query string: month: /);
  });
});
