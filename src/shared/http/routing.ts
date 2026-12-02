import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { AppError, sendProblem } from "./problem.ts";

type KnownPath = { segments: string[]; methods: string[] };

const CATCH_ALL = "*";

/** matchit's rank of a segment: a static segment wins over a parameter, a parameter over a wildcard. */
const rankOf = (segment: string): string => {
  if (segment === CATCH_ALL) return "0";
  return segment.startsWith(":") ? "1" : "2";
};

const matches = (segments: string[], pathSegments: string[]): boolean =>
  segments.every((segment, index) => {
    if (segment === CATCH_ALL) return true;
    const pathSegment = pathSegments[index];
    if (pathSegment === undefined) return false;
    return segment.startsWith(":") ? pathSegment !== "" : segment === pathSegment;
  }) &&
  (segments.at(-1) === CATCH_ALL || segments.length === pathSegments.length);

// ponytail: a linear scan over every route per request; a trie if the route count grows past a few hundred.
const routeOf = (knownPaths: Map<string, KnownPath>, path: string): KnownPath | undefined => {
  const pathSegments = path.split("/");
  const candidates = [...knownPaths.values()].filter(({ segments }) => matches(segments, pathSegments));
  const rank = ({ segments }: KnownPath) => segments.map(rankOf).join("");
  return candidates.sort((left, right) => rank(right).localeCompare(rank(left)))[0];
};

/**
 * axum's router: a known path without the method is an empty 405 listing the path's methods in registration order,
 * `GET` bringing `HEAD`; anything else is the 404 problem, compressed like any reply and read without its body.
 */
export const registerFallbacks = (app: FastifyInstance): void => {
  const knownPaths = new Map<string, KnownPath>();
  app.addHook("onRoute", ({ url, method, routePath, prefixTrailingSlash }) => {
    if (url === CATCH_ALL) return;
    // Fastify serves a plugin's `/` at `<prefix>` and `<prefix>/` but reports only the first (`routePath` "").
    const urls = routePath === "" && prefixTrailingSlash !== "no-slash" ? [url, `${url}/`] : [url];
    for (const routeUrl of urls) {
      const known = knownPaths.get(routeUrl) ?? { segments: routeUrl.split("/"), methods: [] };
      const methods = [method].flat();
      // @fastify/static declares `["HEAD", "GET"]`; axum's `get` lists `GET,HEAD`.
      const ordered = methods.filter((name) => name !== "HEAD" || !methods.includes("GET"));
      for (const routeMethod of ordered.flatMap((name) => (name === "GET" ? ["GET", "HEAD"] : [name]))) {
        if (!known.methods.includes(routeMethod)) known.methods.push(routeMethod);
      }
      knownPaths.set(routeUrl, known);
    }
  });
  // Scans matched routes too: find-my-way sends `PATCH /api/categories/pins` to `:id`, matchit to `pins` (405).
  app.addHook("onRequest", async (request, reply) => {
    const [path = ""] = request.url.split("?");
    const known = routeOf(knownPaths, path);
    if (known === undefined || known.methods.includes(request.method)) return;
    return reply.code(405).header("allow", known.methods.join(",")).send();
  });
  const notFound = async (_request: FastifyRequest, reply: FastifyReply) => sendProblem(reply, AppError.notFound());
  // Answered in `onRequest`, before a body is read; the handler is never reached.
  app.all(CATCH_ALL, { schema: { hide: true }, onRequest: notFound }, notFound);
};
