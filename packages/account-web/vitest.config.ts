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
              // A stand-in for the relay's AccountAdmin entrypoint (the RELAY service binding in
              // wrangler.jsonc). It records each reset and deletion; `failNext` makes the next
              // call throw.
              workers: [
                {
                  name: "conveno-relay",
                  modules: true,
                  compatibilityDate: "2026-11-27",
                  script: `
import { WorkerEntrypoint } from "cloudflare:workers";
const resets = [];
const epochs = {};
const deleted = [];
let fail = false;
export class AccountAdmin extends WorkerEntrypoint {
  async resetAccount(accountId, epoch) {
    if (fail) { fail = false; throw new Error("relay down"); }
    resets.push(accountId);
    epochs[accountId] = epoch;
    return Date.now();
  }
  async raiseEpoch(accountId, epoch) {
    if (fail) { fail = false; throw new Error("relay down"); }
    epochs[accountId] = Math.max(epochs[accountId] ?? 0, epoch);
  }
  epochOf(accountId) { return epochs[accountId]; }
  async deleteAccount(accountId) {
    if (fail) { fail = false; throw new Error("relay down"); }
    deleted.push(accountId);
  }
  resets() { return resets; }
  deleted() { return deleted; }
  failNext() { fail = true; }
}
export default { fetch: () => new Response("not found", { status: 404 }) };
`,
                },
              ],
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
