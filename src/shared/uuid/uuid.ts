import { z } from "zod";

const hyphenatedForm = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const simpleForm = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/i;

/** `Uuid::parse_str`'s wrappers: `{…}` and `urn:uuid:…` (any case) hold the hyphenated form only. */
const hyphenatedOf = (text: string): string => {
  const simpleParts = simpleForm.exec(text);
  if (simpleParts) return simpleParts.slice(1).join("-").toLowerCase();
  if (/^\{.{36}\}$/.test(text)) return text.slice(1, -1).toLowerCase();
  if (/^urn:uuid:.{36}$/i.test(text)) return text.slice("urn:uuid:".length).toLowerCase();
  return text.toLowerCase();
};

/** The contract states the format without a pattern; `z.uuid()` would add one. */
export const uuid = z.string().meta({ format: "uuid" });

/** An id in any form the `uuid` crate parses, as PostgreSQL prints it, so ids compare as `Uuid` values do. */
export const uuidInput = uuid
  .refine((text) => hyphenatedForm.test(hyphenatedOf(text)), { message: "must be a UUID" })
  .transform(hyphenatedOf);
