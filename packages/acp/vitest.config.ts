import { defineConfig } from "vitest/config";

// The host tests start a real ACP agent process per test, which takes a few seconds on a busy CI
// runner (Windows in particular), so they get more than the default 5 s.
export default defineConfig({
  test: {
    // Slow CI runners (Windows most of all) time out a test now and then; retry only there.
    retry: process.env.CI ? 2 : 0,
    setupFiles: ["../../vitest.setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
