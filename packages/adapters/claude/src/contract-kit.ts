import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Adapter, AdapterEnv, ConfigChange, ConfigComponent } from "@conveno/core";
import { type Message, newMessageId, newSessionId } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The install, uninstall and detect behaviour every adapter shares. Each adapter's test file calls
 * `adapterContract` once and keeps only what is specific to its CLI.
 */
export interface ContractSpec {
  name: string;
  adapter: Adapter;
  /** The adapter as the package's default export. */
  defaultExport: Adapter;
  binary: string;
  /** What `<binary> --version` prints, and the version detect must read from it. */
  versionOutput: string;
  version: string;
  env: (home: string, over?: Partial<AdapterEnv>) => AdapterEnv;
  /** Where detect says the config lives. */
  configPaths: (home: string) => string[];
  /** Components of a first install, in plan order. */
  components: ConfigComponent[];
  /** Files a user may already have, relative to home. Each set must come back byte for byte. */
  existing: Record<string, string>[];
  /** Files that make plan throw, relative to home. */
  malformed: Record<string, string>[];
}

export async function apply(changes: ConfigChange[]): Promise<void> {
  for (const c of changes) {
    if (c.deleteFile) {
      await rm(c.path, { force: true });
      continue;
    }
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after);
  }
}

export async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

export const textMessage = (text: string, over: { urgent?: boolean } = {}): Message =>
  ({
    kind: "text",
    body: { text },
    id: newMessageId(),
    from: newSessionId(),
    to: "someone",
    urgent: over.urgent ?? false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  }) as Message;

async function snapshot(dir: string, prefix = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = join(prefix, e.name);
    if (e.isDirectory()) Object.assign(out, await snapshot(dir, rel));
    else out[rel.replaceAll("\\", "/")] = await readFile(join(dir, rel), "utf8");
  }
  return out;
}

async function seed(home: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) await put(join(home, rel), text);
}

export function adapterContract(spec: ContractSpec): void {
  const { adapter } = spec;
  let home: string;
  const env = (over: Partial<AdapterEnv> = {}) => spec.env(home, over);
  const kinds = (changes: ConfigChange[]) => new Set(changes.map((c) => c.kind));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), `conveno-${spec.name}-contract-`));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  describe(`${spec.name} adapter contract`, () => {
    it("is the default export", () => {
      expect(spec.defaultExport).toBe(adapter);
    });

    it("detect reads the version from the binary", async () => {
      const exec = vi.fn(async () => ({ code: 0, stdout: spec.versionOutput }));
      const d = await adapter.detect(env({ exec }));
      expect(exec).toHaveBeenCalledWith(spec.binary, ["--version"]);
      expect(d).toMatchObject({ installed: true, version: spec.version, binary: spec.binary });
      expect(d.configPaths).toEqual(spec.configPaths(home));
    });

    it("detect reports not installed when exec fails or exits non-zero", async () => {
      const thrown = await adapter.detect(
        env({
          exec: async () => {
            throw new Error("ENOENT");
          },
        }),
      );
      const nonZero = await adapter.detect(env({ exec: async () => ({ code: 1, stdout: "" }) }));
      expect([thrown.installed, nonZero.installed]).toEqual([false, false]);
    });

    it("plans a first install as additions, and nothing once installed", async () => {
      const changes = await adapter.plan(env());
      expect(changes.map((c) => c.component)).toEqual(spec.components);
      expect(kinds(changes)).toEqual(new Set(["add"]));
      await apply(changes);
      expect(await adapter.plan(env())).toEqual([]);
    });

    it("plans no uninstall when nothing is installed", async () => {
      expect(await adapter.uninstallPlan(env())).toEqual([]);
    });

    it("uninstalls as removals, then has nothing left to remove", async () => {
      await apply(await adapter.plan(env()));
      const changes = await adapter.uninstallPlan(env());
      expect(changes.map((c) => c.component)).toEqual(spec.components);
      expect(kinds(changes)).toEqual(new Set(["remove"]));
      await apply(changes);
      expect(await adapter.uninstallPlan(env())).toEqual([]);
    });

    it("updates a moved conveno command in place, ending as a fresh install of the new one", async () => {
      await apply(await adapter.plan(env({ conveno: { command: ["/old/conveno"] } })));
      const moved = env({ conveno: { command: ["/new/conveno"] } });
      const changes = await adapter.plan(moved);
      expect(kinds(changes)).toEqual(new Set(["update"]));
      await apply(changes);
      expect(await adapter.plan(moved)).toEqual([]);
      const updated = await snapshot(home);

      await rm(home, { recursive: true });
      await mkdir(home);
      await apply(await adapter.plan(moved));
      expect(updated).toEqual(await snapshot(home));
    });

    it.each(spec.existing.map((files) => [Object.keys(files).join(", "), files] as const))(
      "gives back every byte after install then uninstall: %s",
      async (_name, files) => {
        await seed(home, files);
        await apply(await adapter.plan(env()));
        await apply(await adapter.uninstallPlan(env()));
        const after = await snapshot(home);
        for (const [rel, text] of Object.entries(files)) expect(after[rel]).toBe(text);
        expect(Object.keys(after).sort()).toEqual(Object.keys(files).sort());
      },
    );

    it.each(spec.malformed.map((files) => [Object.keys(files).join(", "), files] as const))(
      "refuses a malformed file and leaves it alone: %s",
      async (_name, files) => {
        await seed(home, files);
        await expect(adapter.plan(env())).rejects.toThrow();
        expect(await snapshot(home)).toEqual(files);
      },
    );
  });
}
