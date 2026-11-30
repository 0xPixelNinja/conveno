import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateAuthSchema, MIGRATION_FILE } from "../../scripts/generate-schema.ts";

describe("D1 schema", () => {
  it("matches what Better Auth generates for the configured plugins", async () => {
    // Fails when a plugin or option changes without `pnpm schema:generate`.
    expect(readFileSync(MIGRATION_FILE, "utf8")).toBe(await generateAuthSchema());
  });

  it("has a table for every plugin in use", async () => {
    const sql = await generateAuthSchema();
    for (const table of [
      "user",
      "session",
      "account",
      "verification",
      "jwks",
      "passkey",
      "deviceCode",
      "rateLimit",
    ]) {
      expect(sql).toContain(`create table "${table}"`);
    }
  });
});
