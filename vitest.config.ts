import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Vitest 5 hides console output of passing tests; the contract test prints the pending set for CI.
    silent: false,
    include: ["src/**/*.test.ts", "test/**/*.test.ts", "contract/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    setupFiles: ["test/msw.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "contract/normalize.ts"],
      exclude: ["src/server.ts"],
      thresholds: { statements: 90, branches: 90, functions: 90, lines: 90 },
    },
  },
});
