import { expect, it } from "vitest";

import { uuidInput } from "../../uuid.ts";

const hyphenated = "2d1f3c4e-ab12-4000-8000-00000000c0de";

it("uuid_input_takes_the_forms_uuid_parses_and_answers_hyphenated_lowercase", () => {
  for (const form of [
    hyphenated,
    hyphenated.toUpperCase(),
    hyphenated.replaceAll("-", ""),
    `{${hyphenated}}`,
    `urn:uuid:${hyphenated}`,
    `URN:UUID:${hyphenated.toUpperCase()}`,
  ]) {
    expect(uuidInput.parse(form), form).toBe(hyphenated);
  }
});

it("uuid_input_refuses_what_uuid_refuses", () => {
  for (const form of [
    `{${hyphenated.replaceAll("-", "")}}`,
    `urn:uuid:${hyphenated.replaceAll("-", "")}`,
    "2d1f3c4eab12-4000-8000-00000000c0de-",
    hyphenated.replaceAll("-", "").slice(1),
    `${hyphenated.replaceAll("-", "")}0`,
    hyphenated.replace("c0de", "c0dg"),
    `(${hyphenated})`,
    `uuid:urn:${hyphenated}`,
  ]) {
    expect(uuidInput.safeParse(form).success, form).toBe(false);
  }
});
