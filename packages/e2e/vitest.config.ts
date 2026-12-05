import { defineConfig } from "vitest/config";

// Real processes, real sockets and a 15 s liveness sweep: generous timeouts, mostly for Windows CI.
export default defineConfig({
  test: {
    // Slow CI runners (Windows most of all) time out a test now and then; retry only there.
    retry: process.env.CI ? 2 : 0,
    globalSetup: ["./src/global-setup.ts"],
    include: ["src/**/*.test.ts"],
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
