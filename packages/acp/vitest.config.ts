import { defineConfig } from "vitest/config";

// The host tests start a real ACP agent process per test, which takes a few seconds on a busy CI
// runner (Windows in particular), so they get more than the default 5 s.
export default defineConfig({
  test: {
    setupFiles: ["../../vitest.setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
