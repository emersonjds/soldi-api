import { globSync } from "node:fs";
import { expect, it } from "vitest";

it("every_test_file_lives_in_a_unit_or_integration_tests_folder", () => {
  const testFiles = globSync("**/*.test.ts", { exclude: ["**/node_modules/**"] });
  const offenders = testFiles.filter((testFile) => !/(^|\/)__tests__\/(unit|integration)\//.test(testFile));

  expect(offenders).toEqual([]);
});
