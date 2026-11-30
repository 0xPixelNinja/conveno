import { join } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations(join(import.meta.dirname, "migrations"));

// Two projects: the Worker runs inside workerd (Miniflare) with a real D1 database, and the
// Node project holds the checks that need Node itself (the schema generator, the Stripe setup
// script's logic).
// Docs: https://developers.cloudflare.com/workers/testing/vitest-integration/
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              bindings: {
                // Test-only values. None of them is a real credential.
                TEST_MIGRATIONS: migrations,
                BETTER_AUTH_SECRET: "test-only-better-auth-secret-0123456789abcdef",
                GITHUB_CLIENT_ID: "test-github-client-id",
                GITHUB_CLIENT_SECRET: "test-github-client-secret",
                STRIPE_SECRET_KEY: "test-stripe-key",
                STRIPE_WEBHOOK_SECRET: "test-webhook-signing-secret",
              },
            },
          }),
        ],
        test: {
          name: "worker",
          include: ["test/worker/**/*.test.ts"],
          setupFiles: ["./test/worker/setup.ts"],
        },
      },
      {
        test: {
          name: "node",
          include: ["test/node/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
