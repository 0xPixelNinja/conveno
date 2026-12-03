import { defineConfig } from "vitest/config";

// Root config for running every package's tests from the repo root (`pnpm vitest`).
// `pnpm test` runs each package's own `vitest run` through turbo.
export default defineConfig({
  test: {
    setupFiles: ["./vitest.setup.ts"],
    include: ["packages/**/src/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
