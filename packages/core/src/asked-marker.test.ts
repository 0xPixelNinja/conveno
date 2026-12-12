import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ASKED_MAX_AGE_MS, askedMarker, pruneAsked } from "./asked-marker.js";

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

describe("askedMarker", () => {
  it("takes a marker once", async () => {
    const saved = {
      home: process.env.HOME,
      xdg: process.env.XDG_DATA_HOME,
      local: process.env.LOCALAPPDATA,
    };
    const dir = await mkdtemp(join(tmpdir(), "asked-take-"));
    process.env.HOME = dir;
    process.env.XDG_DATA_HOME = join(dir, "data");
    process.env.LOCALAPPDATA = join(dir, "data");
    try {
      const m = askedMarker("take-test");
      expect(await m.take("a")).toBe(false);
      await m.markAsked("a");
      expect(await m.take("a")).toBe(true);
      expect(await m.take("a")).toBe(false);
      expect(await m.wasAsked("a")).toBe(false);
    } finally {
      for (const [k, v] of [
        ["HOME", saved.home],
        ["XDG_DATA_HOME", saved.xdg],
        ["LOCALAPPDATA", saved.local],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
});
