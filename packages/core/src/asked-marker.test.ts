import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASKED_MAX_AGE_MS, pruneAsked } from "./asked-marker.js";

describe("pruneAsked", () => {
  it("removes markers older than a week and keeps newer ones", async () => {
    const dir = await mkdtemp(join(tmpdir(), "asked-"));
    try {
      await writeFile(join(dir, "old"), "");
      await writeFile(join(dir, "new"), "");
      const old = new Date(Date.now() - ASKED_MAX_AGE_MS - 24 * 3600 * 1000);
      await utimes(join(dir, "old"), old, old);
      await pruneAsked(dir);
      expect(await readdir(dir)).toEqual(["new"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ignores a folder that does not exist", async () => {
    await expect(pruneAsked(join(tmpdir(), "no-such-asked-dir"))).resolves.toBeUndefined();
  });
});
