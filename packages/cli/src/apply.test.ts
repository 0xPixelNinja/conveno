import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApplyError,
  applyChanges,
  leftEmptyContainer,
  mirrored,
  type PlannedChange,
  presentChanges,
  realIo,
  restoreEntry,
  StaleError,
  StoppedError,
  type WriteIo,
  writeAtomic,
} from "./apply.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
const make = async () => {
  const c = await testCtx();
  ctxs.push(c);
  return c;
};
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const eperm = (path: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`EPERM: operation not permitted, rename '${path}'`), {
    code: "EPERM",
    path,
  });

describe("writeAtomic", () => {
  it("replaces a file through a temp file on POSIX and leaves no temp file", async () => {
    const c = await make();
    const file = join(c.root, "a.json");
    await writeFile(file, "old");
    const seen: string[] = [];
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: (from, to) => {
        seen.push(from);
        return realIo.rename(from, to);
      },
    };
    await writeAtomic(file, "new", io);
    expect(await readFile(file, "utf8")).toBe("new");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/\.a\.json\.conveno-[0-9a-f]{12}\.tmp$/);
    expect(await readdir(c.root)).toEqual(["a.json", "home"]);
  });

  it("names the target, not the temp file, when the rename is refused, and cleans up", async () => {
    const c = await make();
    const file = join(c.root, "settings.json");
    await writeFile(file, "old");
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: async (from) => {
        throw eperm(from);
      },
    };
    const err = await writeAtomic(file, "new", io).catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe("EPERM");
    expect((err as NodeJS.ErrnoException).path).toBe(file);
    expect(await readFile(file, "utf8")).toBe("old");
    expect(await readdir(c.root)).toEqual(["home", "settings.json"]);
  });

  it("on Windows writes in place and never renames, so a locked target is not a problem", async () => {
    const c = await make();
    const file = join(c.root, "settings.json");
    await writeFile(file, "old");
    const io: WriteIo = {
      ...realIo,
      platform: "win32",
      // Windows refuses a rename over a file another process holds open without share-delete.
      rename: async (from) => {
        throw eperm(from);
      },
    };
    await writeAtomic(file, "new content", io);
    expect(await readFile(file, "utf8")).toBe("new content");
    expect(await readdir(c.root)).toEqual(["home", "settings.json"]);
  });

  it("on Windows creates a missing file and its directory", async () => {
    const c = await make();
    const file = join(c.root, "deep", "dir", "new.json");
    await writeAtomic(file, "x", { ...realIo, platform: "win32" });
    expect(await readFile(file, "utf8")).toBe("x");
  });
});

describe("file mode", () => {
  const posix = process.platform === "win32" ? it.skip : it;
  posix("writes a new file with the wanted mode, and fixes it on update", async () => {
    const { stat, chmod } = await import("node:fs/promises");
    const c = await make();
    const file = join(c.root, "bin", "conveno");
    await writeAtomic(file, "#!/bin/sh\n", realIo, 0o755);
    expect((await stat(file)).mode & 0o777).toBe(0o755);
    await chmod(file, 0o644);
    await writeAtomic(file, "#!/bin/sh\n# new\n", realIo, 0o755);
    expect((await stat(file)).mode & 0o777).toBe(0o755);
    // Without a wanted mode, the file keeps its own.
    await writeAtomic(file, "#!/bin/sh\n# newer\n");
    expect((await stat(file)).mode & 0o777).toBe(0o755);
  });
});

describe("applyChanges is all or nothing", () => {
  const plan = (c: TestCtx, name: string, before: string | null, after: string): PlannedChange => ({
    cli: "claude",
    installed: false,
    change: {
      component: "mcp",
      kind: "add",
      path: join(c.home, name),
      before,
      after,
      description: `edit ${name}`,
    },
  });

  it("stopped between two files: the first is put back, nothing is left, and it says it stopped", async () => {
    const c = await make();
    const a = plan(c, ".claude.json", '{"a":1}', '{"a":2}');
    const b = plan(c, "settings.json", '{"b":1}', '{"b":2}');
    await writeFile(a.change.path, a.change.before ?? "");
    await writeFile(b.change.path, b.change.before ?? "");
    const ctl = new AbortController();
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      // The person stops right after the first file lands.
      rename: async (from, to) => {
        await realIo.rename(from, to);
        if (to === a.change.path) ctl.abort();
      },
    };
    const err = await applyChanges(c, [a, b], { io, signal: ctl.signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoppedError);
    expect(await readFile(a.change.path, "utf8")).toBe('{"a":1}');
    expect(await readFile(b.change.path, "utf8")).toBe('{"b":1}');
    expect((await readdir(c.home)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("stopped before anything is written: no file is touched and no backup is made", async () => {
    const c = await make();
    const a = plan(c, ".claude.json", '{"a":1}', '{"a":2}');
    await writeFile(a.change.path, a.change.before ?? "");
    const ctl = new AbortController();
    ctl.abort();
    const err = await applyChanges(c, [a], { signal: ctl.signal }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoppedError);
    expect(await readFile(a.change.path, "utf8")).toBe('{"a":1}');
  });

  it("puts the first file back and drops the backups when the second write fails", async () => {
    const c = await make();
    const a = plan(c, ".claude.json", '{"a":1}', '{"a":2}');
    const b = plan(c, "settings.json", '{"b":1}', '{"b":2}');
    await writeFile(a.change.path, a.change.before ?? "");
    await writeFile(b.change.path, b.change.before ?? "");
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: async (from, to) => {
        if (to === b.change.path) throw eperm(from);
        return realIo.rename(from, to);
      },
    };
    const err = await applyChanges(c, [a, b], { io }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).rolledBack).toBe(true);
    expect(((err as ApplyError).cause as NodeJS.ErrnoException).code).toBe("EPERM");
    expect(await readFile(a.change.path, "utf8")).toBe('{"a":1}');
    expect(await readFile(b.change.path, "utf8")).toBe('{"b":1}');
    expect(existsSync((err as ApplyError).backupDir)).toBe(false);
    expect((await readdir(c.home)).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("plans the rest again when the tool's own command changed another planned file", async () => {
    // `claude mcp add` also moves an old setting into a new ~/.claude/settings.json.
    const c = await make();
    const a = plan(c, ".claude.json", '{"a":1}', '{"a":2}');
    const b = plan(c, "settings.json", null, '{"hooks":1}');
    a.installed = true;
    a.change.viaCommand = ["claude", "mcp", "add"];
    await writeFile(a.change.path, a.change.before ?? "");
    c.exec = async () => {
      await writeFile(a.change.path, '{"a":2}');
      await writeFile(b.change.path, '{"migrated":true}');
      return { code: 0, stdout: "" };
    };
    let replans = 0;
    const applied = await applyChanges(c, [a, b], {
      replan: async () => {
        replans++;
        const fresh = plan(c, "settings.json", '{"migrated":true}', '{"migrated":true,"hooks":1}');
        return [fresh];
      },
    });
    expect(replans).toBe(1);
    expect(await readFile(b.change.path, "utf8")).toBe('{"migrated":true,"hooks":1}');
    expect(await readFile(a.change.path, "utf8")).toBe('{"a":2}');
    expect(applied.how.map((h) => h.via)).toEqual(["command", "file"]);
  });

  it("still fails as changed when nothing the tool ran explains it", async () => {
    const c = await make();
    const b = plan(c, "settings.json", null, '{"hooks":1}');
    await writeFile(b.change.path, "{}");
    const err = await applyChanges(c, [b], { replan: async () => [b] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleError);
  });

  it("removes a folder left empty by a deleted file, and keeps one with other files", async () => {
    const c = await make();
    const mk = (dir: string, name: string): PlannedChange => ({
      cli: "grok",
      installed: false,
      change: {
        component: "hooks",
        kind: "remove",
        path: join(c.home, dir, name),
        before: "x",
        after: "",
        deleteFile: true,
        pruneEmptyDir: true,
        description: "remove",
      },
    });
    await mkdir(join(c.home, "empty"), { recursive: true });
    await mkdir(join(c.home, "shared"), { recursive: true });
    await writeFile(join(c.home, "empty", "a"), "x");
    await writeFile(join(c.home, "empty", "b"), "x");
    await writeFile(join(c.home, "shared", "a"), "x");
    await writeFile(join(c.home, "shared", "theirs"), "x");
    await applyChanges(c, [mk("empty", "a"), mk("empty", "b"), mk("shared", "a")]);
    expect(existsSync(join(c.home, "empty"))).toBe(false);
    expect(existsSync(join(c.home, "shared", "theirs"))).toBe(true);
  });

  it("takes away the empty folder of a file that a later setup already moved away", async () => {
    const c = await make();
    const file = join(c.home, "plugins", "conveno.js");
    await mkdir(dirname(file), { recursive: true });
    const entry = {
      cli: "opencode",
      path: file,
      backup: null,
      description: "x",
      pruneEmptyDir: true,
    };
    expect(await restoreEntry(c.home, entry as never)).toBe("gone");
    expect(existsSync(join(c.home, "plugins"))).toBe(false);
    // A file the setup replaced (it has a backup) leaves its folder alone.
    await mkdir(dirname(file), { recursive: true });
    await restoreEntry(c.home, { ...entry, backup: "b" } as never);
    expect(existsSync(join(c.home, "plugins"))).toBe(true);
  });

  it("climbs as many empty folders as asked, and stops at one that is not empty", async () => {
    const c = await make();
    const deep = join(c.home, "top", "plugin", "sidecars", "id", "sidecar.json");
    await mkdir(dirname(deep), { recursive: true });
    await writeFile(deep, "x");
    await writeFile(join(c.home, "top", "keep"), "x");
    await applyChanges(c, [
      {
        cli: "antigravity",
        installed: false,
        change: {
          component: "hooks",
          kind: "remove",
          path: deep,
          before: "x",
          after: "",
          deleteFile: true,
          pruneEmptyDir: 5,
          description: "remove",
        },
      },
    ]);
    expect(existsSync(join(c.home, "top", "plugin"))).toBe(false);
    expect(existsSync(join(c.home, "top", "keep"))).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "honors the change's mode and records pruneEmptyDir in the manifest",
    async () => {
      const { stat } = await import("node:fs/promises");
      const { listManifests } = await import("./apply.js");
      const c = await make();
      const path = join(c.home, ".conveno", "bin", "conveno");
      await applyChanges(c, [
        {
          cli: "grok",
          installed: false,
          change: {
            component: "hooks",
            kind: "add",
            path,
            before: null,
            after: "#!/bin/sh\n",
            mode: 0o755,
            pruneEmptyDir: 2,
            description: "launcher",
          },
        },
      ]);
      expect((await stat(path)).mode & 0o777).toBe(0o755);
      const [m] = await listManifests(c);
      expect(m?.manifest.entries[0]?.pruneEmptyDir).toBe(2);
    },
  );

  it("removes a file it created when a later write fails", async () => {
    const c = await make();
    const a = plan(c, "new.json", null, "{}");
    const b = plan(c, "settings.json", "1", "2");
    await writeFile(b.change.path, "1");
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: async (from, to) => {
        if (to === b.change.path) throw eperm(from);
        return realIo.rename(from, to);
      },
    };
    await expect(applyChanges(c, [a, b], { io })).rejects.toBeInstanceOf(ApplyError);
    expect(existsSync(a.change.path)).toBe(false);
  });

  it("keeps the backups and names the files it could not restore", async () => {
    const c = await make();
    const a = plan(c, ".claude.json", "1", "2");
    const b = plan(c, "settings.json", "1", "2");
    await writeFile(a.change.path, "1");
    await writeFile(b.change.path, "1");
    let writes = 0;
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: async (from, to) => {
        writes++;
        // First write works, the second fails, and so does the restore of the first.
        if (writes === 1) return realIo.rename(from, to);
        throw eperm(from);
      },
    };
    const err = (await applyChanges(c, [a, b], { io }).catch((e: unknown) => e)) as ApplyError;
    expect(err.rolledBack).toBe(false);
    expect(err.notRestored).toEqual([a.change.path]);
    expect(existsSync(err.backupDir)).toBe(true);
    expect(await readFile(join(err.backupDir, mirrored(a.change.path)), "utf8")).toBe("1");
  });

  it("restores earlier files and reports nothing changed when a file went stale", async () => {
    const c = await make();
    const a = plan(c, ".claude.json", "1", "2");
    const b = plan(c, "settings.json", "1", "2");
    await writeFile(a.change.path, "1");
    await writeFile(b.change.path, "1");
    const io: WriteIo = {
      ...realIo,
      platform: "linux",
      rename: async (from, to) => {
        await realIo.rename(from, to);
        // Someone edits the second file right after the first write lands.
        if (to === a.change.path) await writeFile(b.change.path, "edited");
      },
    };
    const err = (await applyChanges(c, [a, b], { io }).catch((e: unknown) => e)) as StaleError;
    expect(err).toBeInstanceOf(StaleError);
    expect(err.rolledBack).toBe(true);
    expect(await readFile(a.change.path, "utf8")).toBe("1");
    expect(await readFile(b.change.path, "utf8")).toBe("edited");
  });
});

describe("leftEmptyContainer", () => {
  it("spots an empty mcpServers that the plan dropped", () => {
    expect(leftEmptyContainer('{"a":1,"mcpServers":{}}', '{"a":1}')).toBe(true);
  });

  it("leaves other differences and kept containers alone", () => {
    expect(leftEmptyContainer('{"a":1,"mcpServers":{}}', '{"a":2}')).toBe(false);
    expect(leftEmptyContainer('{"mcpServers":{}}', '{"mcpServers":{}}')).toBe(false);
    expect(leftEmptyContainer('{"mcpServers":{"x":{}}}', "{}")).toBe(false);
    expect(leftEmptyContainer("not json", "{}")).toBe(false);
  });
});

describe("presentChanges", () => {
  const item = (before: string | null, after: string): PlannedChange => ({
    cli: "claude",
    installed: true,
    change: { component: "hooks", kind: "add", path: "/h/f.js", before, after, description: "d" },
  });

  it("sums up a long new file in one line instead of printing it", async () => {
    const c = await testCtx();
    presentChanges(c, [item(null, Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n"))]);
    expect(c.outText()).toContain("A new file of 200 lines");
    expect(c.outText()).not.toContain("line 150");
    await c.cleanup();
  });

  it("still shows a short new file in full", async () => {
    const c = await testCtx();
    presentChanges(c, [item(null, "a\nb")]);
    expect(c.outText()).toContain("+b");
    await c.cleanup();
  });
});
