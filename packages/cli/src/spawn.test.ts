import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { fakeAdapter, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});
const make = async (over: Parameters<typeof testCtx>[0] = {}): Promise<TestCtx> => {
  const c = await testCtx(over);
  ctxs.push(c);
  return c;
};

describe("conveno spawn: usage", () => {
  it("is hidden from the help but has its own options", async () => {
    const c = await make();
    expect(await main(["--help"], c)).toBe(0);
    expect(c.outText()).not.toContain("spawn");
    c.stdout.length = 0;
    expect(await main(["spawn", "--help"], c)).toBe(0);
    const help = c.outText();
    for (const flag of [
      "--cwd",
      "--name",
      "--task",
      "--task-file",
      "--window",
      "--access",
      "--yes",
    ]) {
      expect(help).toContain(flag);
    }
  });

  it("needs exactly one CLI name", async () => {
    const c = await make();
    expect(await main(["spawn"], c)).toBe(2);
    expect(c.errText()).toContain("needs exactly one CLI name");
    expect(await main(["spawn", "claude", "codex"], await make())).toBe(2);
  });

  it("refuses a CLI it cannot start, naming the ones it can", async () => {
    const c = await make();
    expect(await main(["spawn", "bash", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain('"bash" is not a CLI Conveno can start');
    expect(c.errText()).toContain("claude, codex");
  });

  it("refuses --task together with --task-file", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--task", "a", "--task-file", "b", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("not both");
  });

  it("says when the task file cannot be read", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--task-file", "missing.md", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("Cannot read the task file missing.md");
  });

  it("suggests the right flag for a typo", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--windo"], c)).toBe(2);
    expect(c.errText()).toContain("Did you mean --window?");
  });
});

describe("conveno spawn: --allow", () => {
  it("was removed and says to use --access", async () => {
    for (const args of [["--allow", "read,search"], ["--allow=read"]]) {
      const c = await make();
      expect(await main(["spawn", "claude", ...args, "--yes"], c)).toBe(2);
      expect(c.errText()).toContain("--allow was removed");
      expect(c.errText()).toContain("--access read, edit or full");
    }
  });
});

describe("conveno spawn: --access", () => {
  it("rejects an unknown preset and lists the values", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--access", "root", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("read, edit, full");
  });

  it("accepts each preset", async () => {
    for (const a of ["read", "edit", "full"]) {
      const c = await make({
        adapters: [
          fakeAdapter({
            cli: "claude",
            detect: async () => ({ installed: false, configPaths: [] }),
          }),
        ],
      });
      // The adapter stops the run after the flag was read.
      expect(await main(["spawn", "claude", "--access", a, "--yes"], c)).toBe(1);
      expect(c.errText()).not.toContain("not an access preset");
    }
  });
});

describe("conveno spawn: guards", () => {
  it("needs --yes when there is no terminal to ask in", async () => {
    const c = await make({ interactive: false });
    expect(await main(["spawn", "claude", "--task", "x"], c)).toBe(2);
    expect(c.errText()).toContain("Needs a terminal to confirm");
    expect(c.errText()).toContain("--yes");
  });

  it("starts nothing when the user says no", async () => {
    const c = await make({ interactive: true, confirm: async () => false });
    expect(await main(["spawn", "claude", "--task", "x"], c)).toBe(0);
    expect(c.outText()).toContain("Nothing was started");
  });

  it("asks before it starts, naming the folder", async () => {
    let asked = "";
    const c = await make({
      interactive: true,
      confirm: async (q) => {
        asked = q;
        return false;
      },
    });
    await main(["spawn", "claude", "--task", "x"], c);
    expect(asked).toBe("Start claude in ~ in the background with a first task?");
    await main(["spawn", "claude", "--window", "--task", "x"], c);
    expect(asked).toBe("Start claude in ~ with a first task?");
  });

  it("stops when the adapter says the CLI is not installed", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({
          cli: "claude",
          displayName: "Claude Code",
          detect: async () => ({ installed: false, configPaths: [] }),
        }),
      ],
    });
    expect(await main(["spawn", "claude", "--task", "x", "--yes"], c)).toBe(1);
    expect(c.errText()).toContain("Claude Code is not installed");
  });

  it("gives the process walk 8 s to find the agent that ran the command", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({ cli: "claude", detect: async () => ({ installed: true, configPaths: [] }) }),
      ],
    });
    const asked: number[] = [];
    c.connect = (async () => ({ close: async () => undefined })) as unknown as typeof c.connect;
    c.ancestry = async (ms) => {
      asked.push(ms);
      throw new Error("stop here");
    };
    await main(["spawn", "claude", "--task", "x", "--yes"], c);
    expect(asked).toEqual([8_000]);
  });

  it("walks the ancestors nearest first until one is a registered session", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({ cli: "claude", detect: async () => ({ installed: true, configPaths: [] }) }),
      ],
    });
    const asked: number[] = [];
    let max: number | undefined;
    c.connect = (async () => ({
      close: async () => undefined,
      "session.byHost": async ({ pid }: { pid: number }) => {
        asked.push(pid);
        return pid === 30 ? { session: { id: "s", name: "claude@x", spawnDepth: 0 } } : {};
      },
    })) as unknown as typeof c.connect;
    c.ancestry = async (_ms, m) => {
      max = m;
      return { entries: [], pids: [10, 20, 30, 40, 50], hostPid: 10, complete: true };
    };
    await main(["spawn", "claude", "--task", "x", "--yes"], c).catch(() => 1);
    expect(asked).toEqual([10, 20, 30]);
    expect(max).toBeGreaterThanOrEqual(16);
  });

  it("asks about every ancestor, at most 16, when none is a session", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({ cli: "claude", detect: async () => ({ installed: true, configPaths: [] }) }),
      ],
    });
    const asked: number[] = [];
    c.connect = (async () => ({
      close: async () => undefined,
      "session.byHost": async ({ pid }: { pid: number }) => {
        asked.push(pid);
        return {};
      },
    })) as unknown as typeof c.connect;
    c.ancestry = async () => ({
      entries: [],
      pids: Array.from({ length: 20 }, (_, i) => i + 1),
      hostPid: 1,
      complete: true,
    });
    await main(["spawn", "claude", "--task", "x", "--yes"], c).catch(() => 1);
    expect(asked).toHaveLength(16);
  });

  it("reads the task from a file", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({
          cli: "claude",
          detect: async () => ({ installed: false, configPaths: [] }),
        }),
      ],
    });
    await writeFile(join(c.cwd, "task.md"), "do the thing\n");
    // The adapter stops the run after the file was read, which is all this checks.
    expect(await main(["spawn", "claude", "--task-file", "task.md", "--yes"], c)).toBe(1);
    expect(c.errText()).not.toContain("Cannot read the task file");
  });
});

describe("conveno spawn-run", () => {
  it("needs a launch file", async () => {
    const c = await make();
    expect(await main(["spawn-run"], c)).toBe(2);
    expect(c.errText()).toContain("needs a launch file");
  });

  it("reports a launch file that is not there", async () => {
    const c = await make();
    expect(await main(["spawn-run", join(c.root, "none.json")], c)).toBe(1);
    expect(c.errText()).toContain("Could not read the launch file");
  });
});

describe("conveno spawn --window", () => {
  it("is in the help, and the old mode flags are gone", async () => {
    const c = await make();
    expect(await main(["spawn", "--help"], c)).toBe(0);
    const help = c.outText();
    expect(help).toContain("--window");
    for (const old of ["--mode", "--headless", "--acp", "--one-shot"]) {
      expect(help).not.toContain(old);
    }
  });

  it("refuses the removed flags", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--mode", "once", "--yes"], c)).toBe(2);
  });
});
