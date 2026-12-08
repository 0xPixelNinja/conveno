import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PromptCancelled } from "./fmt.js";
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
  it("is listed for technical users and has its own options", async () => {
    const c = await make();
    expect(await main(["--help"], c)).toBe(0);
    expect(c.outText()).toMatch(/For scripts and technical users[\s\S]*\n {2}spawn /);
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
      "--model",
      "--effort",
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
      expect(c.errText()).toContain("--access research, read, edit or full");
    }
  });
});

describe("conveno spawn: --access", () => {
  it("rejects an unknown preset and lists the values", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--access", "root", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("research, read, edit, full");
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

describe("conveno spawn: --model and --effort", () => {
  it("accepts them and reaches the adapter check", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({ cli: "claude", detect: async () => ({ installed: false, configPaths: [] }) }),
      ],
    });
    expect(await main(["spawn", "claude", "--model", "opus", "--effort", "high", "--yes"], c)).toBe(
      1,
    );
    expect(c.errText()).not.toContain("is empty");
  });

  it("rejects an empty value", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--model", "  ", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain("--model");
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
      env: { DISPLAY: ":0" },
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

  it("refuses a window with no desktop, before it asks anything", async () => {
    let asked = false;
    const c = await make({
      platform: "win32",
      env: { SSH_CONNECTION: "1 2 3 4" },
      interactive: true,
      confirm: async () => {
        asked = true;
        return true;
      },
    });
    expect(await main(["spawn", "opencode", "--window", "--yes"], c)).toBe(1);
    expect(c.errText()).toContain("No window can open here");
    expect(c.errText()).toContain("background");
    expect(asked).toBe(false);
  });

  it("exits 130 when the confirm prompt is closed with Ctrl+C", async () => {
    const c = await make({
      interactive: true,
      confirm: async () => {
        throw new PromptCancelled();
      },
    });
    expect(await main(["spawn", "claude", "--task", "x"], c)).toBe(130);
    expect(c.errText()).not.toMatch(/stopped before it could finish|unsettled/);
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

  it("sends no requester: a CLI spawn belongs to the human", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({ cli: "claude", detect: async () => ({ installed: true, configPaths: [] }) }),
      ],
    });
    const calls: string[] = [];
    c.connect = (async () => ({
      close: async () => undefined,
      "session.byHost": async () => {
        calls.push("byHost");
        return {};
      },
    })) as unknown as typeof c.connect;
    c.ancestry = async () => {
      calls.push("ancestry");
      return { entries: [], pids: [10], hostPid: 10, complete: true };
    };
    await main(["spawn", "claude", "--task", "x", "--yes"], c).catch(() => 1);
    expect(calls).toEqual([]);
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
      expect(help).not.toMatch(new RegExp(`${old}(?![a-z])`));
    }
  });

  it("refuses the removed flags", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--mode", "once", "--yes"], c)).toBe(2);
  });
});
