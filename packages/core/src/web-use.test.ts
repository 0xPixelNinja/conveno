import { mkdir, mkdtemp, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WEB_USE_MAX_AGE_MS, webUse } from "./web-use.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-web-use-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const age = async (ms: number) => {
  const folder = join(dir, "opencode-web-use");
  const at = (Date.now() - ms) / 1000;
  for (const f of await readdir(folder)) await utimes(join(folder, f), at, at);
};

describe("webUse", () => {
  it("counts for one server and one folder", async () => {
    const w = webUse(dir);
    expect(await w.active(1, "/a")).toBe(false);
    await w.mark(1, "/a");
    expect(await w.active(1, "/a")).toBe(true);
    expect(await w.active(1, "/b")).toBe(false);
    expect(await w.active(2, "/a")).toBe(false);
  });

  it.skipIf(process.platform === "win32")("finds the folder through a link", async () => {
    const w = webUse(dir);
    await mkdir(join(dir, "real"));
    await symlink(join(dir, "real"), join(dir, "link"));
    await w.mark(1, join(dir, "link"));
    expect(await w.active(1, join(dir, "real"))).toBe(true);
  });

  it("ends when unused for long, and the next mark removes old notes", async () => {
    const w = webUse(dir);
    await w.mark(1, "/a");
    await age(WEB_USE_MAX_AGE_MS + 60_000);
    expect(await w.active(1, "/a")).toBe(false);
    await w.touch(1, "/a");
    expect(await w.active(1, "/a")).toBe(false);
    await w.mark(1, "/b");
    expect(await readdir(join(dir, "opencode-web-use"))).toHaveLength(1);
  });

  it("a turn keeps a note fresh and never makes one", async () => {
    const w = webUse(dir);
    await w.touch(1, "/a");
    expect(await w.active(1, "/a")).toBe(false);
    await w.mark(1, "/a");
    await age(WEB_USE_MAX_AGE_MS - 60_000);
    await w.touch(1, "/a");
    expect(await w.active(1, "/a", Date.now() + 120_000)).toBe(true);
  });
});
