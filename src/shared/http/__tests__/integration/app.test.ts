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

  it("a client gets 30 s to send the whole request, like the handler budget", async () => {
    const app = await buildTestApp();

    expect(app.server.requestTimeout).toBe(30_000);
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

  it("api answers are not stored by any cache, except the health check and the docs", async () => {
    const app = await buildTestApp();
    const cacheControlOf = async (url: string) => (await app.inject({ method: "GET", url })).headers["cache-control"];

    expect(await cacheControlOf("/api/auth/me")).toBe("no-store");
    expect(await cacheControlOf("/api/nothing")).toBe("no-store");
    expect(await cacheControlOf("/api/health")).toBeUndefined();
    expect(await cacheControlOf("/api/docs/")).toBeUndefined();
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

  it("a_wrong_method_on_a_known_path_is_an_empty_405_with_allow", async () => {
    const response = await (await buildTestApp()).inject({ method: "DELETE", url: "/api/health" });

    expect(response.statusCode).toBe(405);
    expect(response.body).toBe("");
    expect(response.headers["content-type"]).toBeUndefined();
    expect(response.headers.allow).toBe("GET,HEAD");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBe(jsonPolicy);
  });

  it("allow_lists_each_paths_methods_in_the_rust_order", async () => {
    const app = await buildTestApp();
    const id = "2d1f3c4e-0000-4000-8000-000000000000";
    for (const [method, url, allow] of [
      ["PUT", "/api/me", "PATCH,DELETE"],
      ["PUT", "/api/bills", "GET,HEAD,POST"],
      ["PUT", `/api/bills/${id}`, "PATCH,DELETE"],
      ["PUT", `/api/bills/${id}/pay`, "POST,DELETE"],
      ["POST", `/api/bills/${id}/months/2026-11`, "PUT,DELETE"],
      ["PUT", "/api/categories", "GET,HEAD,POST"],
      ["POST", "/api/categories/pins", "GET,HEAD,PUT"],
      ["PUT", `/api/categories/${id}`, "PATCH,DELETE"],
      ["PUT", "/api/settings", "GET,HEAD,PATCH"],
      ["PUT", "/api/transactions", "GET,HEAD,POST,DELETE"],
      ["PUT", `/api/transactions/${id}`, "PATCH,DELETE"],
    ] as const) {
      const response = await app.inject({ method, url });

      expect(response.statusCode, url).toBe(405);
      expect(response.headers.allow, url).toBe(allow);
    }
  });

  it("a_static_segment_wins_over_a_parameter", async () => {
    const app = await buildTestApp();

    const pins = await app.inject({ method: "PATCH", url: "/api/categories/pins" });
    const count = await app.inject({ method: "DELETE", url: "/api/transactions/count" });

    expect(pins.statusCode).toBe(405);
    expect(pins.headers.allow).toBe("GET,HEAD,PUT");
    expect(count.statusCode).toBe(405);
    expect(count.headers.allow).toBe("GET,HEAD");
  });

  it("a_wrong_method_under_a_wildcard_route_is_a_405", async () => {
    const response = await (await buildTestApp()).inject({ method: "POST", url: "/api/docs/static/x" });

    expect(response.statusCode).toBe(405);
    expect(response.headers.allow).toBe("GET,HEAD");
  });

  it("a_missing_docs_asset_is_the_404_problem", async () => {
    const response = await (await buildTestApp()).inject({ method: "GET", url: "/api/docs/static/nothing.js" });

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toBe("application/problem+json");
    expect(response.json<{ type: string }>().type).toBe("urn:soldi:error:not-found");
  });

  it("the_not_found_reply_is_compressed", async () => {
    const app = await buildTestApp();

    const compressed = await app.inject({
      method: "GET",
      url: "/api/nothing",
      headers: { "accept-encoding": "gzip" },
    });
    const malformed = await app.inject({
      method: "POST",
      url: "/api/nothing",
      payload: "{",
      headers: { "content-type": "application/json" },
    });

    expect(compressed.statusCode).toBe(404);
    expect(compressed.headers["content-encoding"]).toBe("gzip");
    expect(compressed.headers["content-type"]).toBe("application/problem+json");
    expect(malformed.statusCode).toBe(404);
    expect(malformed.json<{ type: string }>().type).toBe("urn:soldi:error:not-found");
  });

  it("json_suffix_bodies_are_json", async () => {
    const app = await buildTestApp();
    app.post(
      "/test/body",
      { schema: { body: z.strictObject({ email: z.string() }) } },
      async (request) => request.body,
    );
    const post = (contentType: string) =>
      app.inject({
        method: "POST",
        url: "/test/body",
        payload: '{"email":"a"}',
        headers: { "content-type": contentType },
      });

    for (const contentType of ["application/merge-patch+json", "application/vnd.api+json; charset=utf-8"]) {
      const response = await post(contentType);

      expect(response.statusCode, contentType).toBe(200);
      expect(response.json(), contentType).toEqual({ email: "a" });
    }
    for (const contentType of ["text/json", "application/json+xml"]) {
      const response = await post(contentType);

      expect(response.statusCode, contentType).toBe(400);
      expect(response.json<{ detail: string }>().detail, contentType).toBe(
        "Expected request with `Content-Type: application/json`",
      );
    }
  });

  it("a_bodyless_request_without_content_type_is_400_on_a_json_route", async () => {
    const app = await buildTestApp();
    app.post("/test/body", { schema: { body: z.strictObject({ email: z.string() }) } }, async () => ({}));

    const response = await app.inject({ method: "POST", url: "/test/body" });

    expect(response.statusCode).toBe(400);
    expect(response.headers["content-type"]).toBe("application/problem+json");
    expect(response.json()).toEqual({
      type: "urn:soldi:error:bad-request",
      title: "Malformed request",
      status: 400,
      detail: "Expected request with `Content-Type: application/json`",
    });
  });
});
