import { defineConfig } from "vitest/config";

// The tests start workerd through Miniflare; the first start can take a few seconds.
export default defineConfig({
  test: { testTimeout: 20_000, hookTimeout: 60_000 },
});
