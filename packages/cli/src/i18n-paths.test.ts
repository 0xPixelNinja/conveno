import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AdapterEnv, ConfigChange } from "@conveno/core";
import { parse } from "@decimalturn/toml-patch";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ADAPTERS } from "./adapters.js";

const BIN_POSIX = "/home/张三/项目/Jürgen 😀/bin.js";
const BIN_WIN = "C:\\Users\\Jürgen\\プロジェクト\\bin.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conveno-i18n-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const envFor = (home: string, platform: NodeJS.Platform, bin: string): AdapterEnv => ({
  home,
  platform,
  cwd: home,
  exec: async () => ({ code: 0, stdout: "1.2.3\n" }),
  conveno: { command: ["node", bin] },
  env: {},
});

async function write(changes: ConfigChange[]): Promise<void> {
  for (const c of changes) {
    if (c.deleteFile) {
      await rm(c.path, { force: true });
      continue;
    }
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after, "utf8");
  }
}

describe.each(Object.entries(ADAPTERS))("%s with non-ASCII paths", (id, adapter) => {
  it("writes config that keeps the path whole and settles on a second run", async () => {
    const home = join(root, "用户", "Jürgen");
    await mkdir(home, { recursive: true });
    const env = envFor(home, "linux", BIN_POSIX);
    const first = await adapter.plan(env);
    expect(first.length).toBeGreaterThan(0);
    await write(first);
    for (const c of first) {
      const text = await readFile(c.path, "utf8");
      expect(text).toBe(c.after);
      expect(text).not.toContain("\ufffd");
      if (c.path.endsWith(".json")) expect(() => JSON.parse(text)).not.toThrow();
      if (c.path.endsWith(".toml")) expect(JSON.stringify(parse(text))).toContain("项目");
    }
    expect(first.some((c) => c.after.includes("项目"))).toBe(true);
    expect(await adapter.plan(env)).toEqual([]);
    void id;
  });

  it("plans for a Windows path with accents and kana", async () => {
    const home = join(root, "w");
    await mkdir(home, { recursive: true });
    const changes = await adapter.plan(envFor(home, "win32", BIN_WIN));
    for (const c of changes) {
      if (c.path.endsWith(".json")) expect(() => JSON.parse(c.after)).not.toThrow();
      if (c.path.endsWith(".toml"))
        expect(JSON.stringify(parse(c.after))).toContain("プロジェクト");
    }
    expect(
      changes.some((c) => c.after.includes("プロジェクト") || c.after.includes("C:\\\\Users")),
    ).toBe(true);
  });
});
