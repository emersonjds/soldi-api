import { DrizzleQueryError } from "drizzle-orm/errors";
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifySchemaValidationError } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { DatabaseError } from "pg";

import { reportError } from "../observability/observability.ts";

export type FieldError = { field: string; message: string };

export type Problem = { type: string; title: string; status: number; detail: string; errors?: FieldError[] };

type ErrorOptions = { retryAfter?: number; category?: string; cause?: unknown };

const problemOf = (
  status: number,
  slug: string,
  title: string,
  detail: string,
  errors: FieldError[] = [],
): Problem => ({
  type: `urn:soldi:error:${slug}`,
  title,
  status,
  detail,
  ...(errors.length > 0 && { errors }),
});

export class AppError extends Error {
  readonly problem: Problem;
  readonly retryAfter: number | undefined;
  /** D42: `database`, `mail` or `other`; it may reach Sentry, the cause never does. */
  readonly category: string | undefined;

  constructor(problem: Problem, { retryAfter, category, cause }: ErrorOptions = {}) {
    super(problem.title, { cause });
    this.problem = problem;
    this.retryAfter = retryAfter;
    this.category = category;
  }

  static badRequest = (detail: string) => new AppError(problemOf(400, "bad-request", "Malformed request", detail));
  static validation = (errors: FieldError[]) =>
    new AppError(problemOf(422, "validation", "Invalid input", "One or more fields are invalid.", errors));
  static invalid = (field: string, message: string) => AppError.validation([{ field, message }]);
  static wrongShape = (error: FieldError) =>
    new AppError(problemOf(422, "validation", "Invalid input", error.message, [error]));
  static unauthorized = () => new AppError(problemOf(401, "unauthorized", "Not signed in", "Sign in to continue."));
  static invalidCredentials = () =>
    new AppError(problemOf(401, "invalid-credentials", "Sign-in failed", "Email or password is incorrect."));
  static forbidden = () => new AppError(problemOf(403, "forbidden", "Not allowed", "You are not allowed to do this."));
  static notFound = () =>
    new AppError(problemOf(404, "not-found", "Not found", "Nothing exists here, or you cannot see it."));
  static conflict = (slug: string, detail: string) => new AppError(problemOf(409, slug, "Conflict", detail));
  static rule = (slug: string, detail: string) => new AppError(problemOf(422, slug, "Rule broken", detail));
  static tooManyRequests = (retryAfter: number) =>
    new AppError(
      problemOf(429, "rate-limited", "Too many requests", `Too many attempts. Try again in ${retryAfter} seconds.`),
      { retryAfter },
    );
  static busy = () =>
    new AppError(problemOf(503, "busy", "Server busy", "The server is busy; try again."), { retryAfter: 1 });
  static internal = (category: string, cause: unknown) =>
    new AppError(problemOf(500, "internal", "Internal error", "Something went wrong on the server."), {
      category,
      cause,
    });
}

/** PostgreSQL text cannot store U+0000; a value holding it is refused before it reaches the database. */
export const rejectNul = (field: string, text: string): void => {
  if (text.includes("\0")) throw AppError.invalid(field, "must not contain NUL characters");
};

// Unicode White_Space, not JS `trim` or `\s`, which differ on U+0085 and U+FEFF.
// SOL-217: a scan, not `^\s+|\s+$`, which is quadratic on a long inner run. Every White_Space code point is one UTF-16 unit.
const WHITE_SPACE = /^\p{White_Space}$/u;
export const trim = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && WHITE_SPACE.test(text.charAt(start))) start += 1;
  while (end > start && WHITE_SPACE.test(text.charAt(end - 1))) end -= 1;
  return text.slice(start, end);
};

/** N1 (SOL-94): at most 140 characters; blank is none. */
export const checkNote = (note: string): string | null => {
  rejectNul("note", note);
  const trimmed = trim(note);
  if ([...trimmed].length > 140) throw AppError.invalid("note", "must have at most 140 characters");
  return trimmed === "" ? null : trimmed;
};

export const expectRow = <Row>(rows: Row[]): Row => {
  const [row] = rows;
  if (row === undefined) throw AppError.notFound();
  return row;
};

/** An unknown or missing key names itself at any depth; any other issue names its top-level key. */
const shapeField = (issue: FastifySchemaValidationError): string => {
  const path = issue.instancePath.split("/").slice(1);
  const unknownKeys = issue.params.keys;
  if (issue.keyword === "unrecognized_keys" && Array.isArray(unknownKeys)) return String(unknownKeys[0]);
  const lastKey = path.at(-1);
  if (issue.message?.endsWith("received undefined") && lastKey !== undefined) return lastKey;
  const [topKey = ""] = path;
  return topKey === "" || /^\d+$/.test(topKey) ? "body" : topKey;
};

export const wrongShape = (issue: FastifySchemaValidationError): AppError =>
  AppError.wrongShape({
    field: shapeField(issue),
    message: (issue.message ?? "").replace("expected object", "expected a JSON object"),
  });

const poolTimeouts = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
]);

export const fromDatabaseError = (error: unknown): AppError => {
  if (error instanceof Error && poolTimeouts.has(error.message)) return AppError.busy();
  if (!(error instanceof DatabaseError)) return AppError.internal("database", error);
  if (error.constraint === "categories_top_color_idx") {
    return AppError.rule("color-taken", "Another active category of this kind has this color.");
  }
  // lock_timeout
  if (error.code === "55P03") return AppError.busy();
  if (error.code === "23505") return AppError.conflict("already-exists", "A record with these values already exists.");
  if (error.code === "23503") return AppError.conflict("in-use", "Other records still point to this one.");
  if (error.code === "23514") return AppError.invalid(error.constraint ?? "input", "value is not allowed");
  if (error.code === "22021") return AppError.invalid("input", "must not contain NUL characters");
  return AppError.internal("database", error);
};

const rejectionDetails: Record<string, string> = {
  FST_ERR_CTP_BODY_TOO_LARGE: "Failed to buffer the request body: length limit exceeded",
  FST_ERR_CTP_INVALID_MEDIA_TYPE: "Expected request with `Content-Type: application/json`",
  FST_ERR_CTP_EMPTY_JSON_BODY: "Failed to parse the request body as JSON",
  FST_ERR_CTP_INVALID_JSON_BODY: "Failed to parse the request body as JSON",
};

const validationPrefixes: Record<string, string> = {
  params: "Invalid URL: ",
  querystring: "Failed to deserialize query string: ",
};

const isClientError = (error: unknown): error is Error & { statusCode: number; code?: string } =>
  error instanceof Error &&
  "statusCode" in error &&
  typeof error.statusCode === "number" &&
  error.statusCode >= 400 &&
  error.statusCode < 500;

export const toAppError = (error: unknown): AppError => {
  if (error instanceof AppError) return error;
  if (error instanceof DrizzleQueryError) return fromDatabaseError(error.cause);
  // Drizzle opens a transaction's connection outside DrizzleQueryError.
  if (error instanceof DatabaseError || (error instanceof Error && poolTimeouts.has(error.message))) {
    return fromDatabaseError(error);
  }
  if (hasZodFastifySchemaValidationErrors(error)) {
    const [firstIssue] = error.validation;
    const context = error.validationContext ?? "";
    if (firstIssue && context === "body") return wrongShape(firstIssue);
    if (firstIssue) {
      return AppError.badRequest(
        `${validationPrefixes[context] ?? ""}${shapeField(firstIssue)}: ${firstIssue.message}`,
      );
    }
  }
  if (isClientError(error)) return AppError.badRequest(rejectionDetails[error.code ?? ""] ?? error.message);
  return AppError.internal("other", error);
};

/** SOL-279: an error message can quote the value PostgreSQL refused, and `stack` starts with the message. */
const describeCause = (cause: unknown) => {
  if (cause instanceof DatabaseError) {
    const { code, constraint, table, column } = cause;
    return { code, constraint, table, column };
  }
  if (!(cause instanceof Error)) return { error: typeof cause };
  const frames = cause.stack?.replace(cause.message, "").split("\n");
  return {
    error: cause.constructor.name,
    code: "code" in cause ? cause.code : undefined,
    stack: frames?.filter((line) => line.startsWith("    at ")).join("\n"),
  };
};

/** D42: an internal cause goes to WARN, never Sentry; returns the fixed text an ERROR line may carry. */
export const logCause = (log: FastifyBaseLogger, error: AppError): string => {
  if (error.category === undefined) return error.problem.type;
  log.warn({ category: error.category, cause: describeCause(error.cause) }, "internal error cause");
  return `internal error: ${error.category}`;
};

export const sendProblem = (reply: FastifyReply, error: AppError): FastifyReply => {
  if (error.category !== undefined) reportError(reply.request, logCause(reply.log, error));
  if (error.problem.status === 503) reportError(reply.request, "server busy");
  if (error.retryAfter !== undefined) reply.header("retry-after", error.retryAfter);
  // A Buffer keeps Fastify from appending `; charset=utf-8` to the exact content type.
  return reply
    .code(error.problem.status)
    .type("application/problem+json")
    .send(Buffer.from(JSON.stringify(error.problem)));
};

export const registerProblemHandlers = (app: FastifyInstance): void => {
  app.setErrorHandler((error, _request, reply) => {
    // A handler timeout answers a bare 503.
    if (error instanceof Error && "code" in error && error.code === "FST_ERR_HANDLER_TIMEOUT") {
      return reply.code(503).send();
    }
    return sendProblem(reply, toAppError(error));
  });
  // Not dead behind the `*` catch-all: @fastify/static calls `callNotFound` for a missing docs asset.
  app.setNotFoundHandler((_request, reply) => sendProblem(reply, AppError.notFound()));
};
