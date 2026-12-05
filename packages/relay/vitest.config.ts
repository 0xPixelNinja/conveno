import { defineConfig } from "vitest/config";

// The tests start workerd through Miniflare; the first start can take a few seconds.
export default defineConfig({
  test: {
    // Slow CI runners (Windows most of all) time out a test now and then; retry only there.
    retry: process.env.CI ? 2 : 0,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
