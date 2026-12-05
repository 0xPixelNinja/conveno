import { defineConfig } from "vitest/config";

// Root config for running every package's tests from the repo root (`pnpm vitest`).
// `pnpm test` runs each package's own `vitest run` through turbo.
export default defineConfig({
  test: {
    // CI runners (Windows especially) are slow enough to time out a test once in a while; a retry
    // only there, so a real failure on a developer's machine still shows at once.
    retry: process.env.CI ? 2 : 0,
    setupFiles: ["./vitest.setup.ts"],
    include: ["packages/**/src/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
});
