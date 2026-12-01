import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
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
