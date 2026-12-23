import { DatabaseError } from "pg";

/** SOL-279: an error message can quote the value PostgreSQL refused, and `stack` starts with the message. */
export const describeCause = (cause: unknown) => {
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
