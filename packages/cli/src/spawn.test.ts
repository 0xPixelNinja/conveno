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
  it("is listed in the help with its options", async () => {
    const c = await make();
    expect(await main(["--help"], c)).toBe(0);
    expect(c.outText()).toContain("spawn <cli> [options]");
    c.stdout.length = 0;
    expect(await main(["spawn", "--help"], c)).toBe(0);
    const help = c.outText();
    for (const flag of ["--cwd", "--name", "--task", "--task-file", "--headless", "--yes"]) {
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
    expect(await main(["spawn", "claude", "--headles"], c)).toBe(2);
    expect(c.errText()).toContain("Did you mean --headless?");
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
    await main(["spawn", "claude", "--headless", "--task", "x"], c);
    expect(asked).toBe("Start claude in ~ in the background with a first task?");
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
    expect(await main(["spawn", "claude", "--headless", "--task", "x", "--yes"], c)).toBe(1);
    expect(c.errText()).toContain("Claude Code is not installed");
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

describe("conveno spawn --mode", () => {
  it("is the first option in the help", async () => {
    const c = await make();
    expect(await main(["spawn", "--help"], c)).toBe(0);
    const help = c.outText();
    expect(help).toContain("--mode window|background|once");
    expect(help.indexOf("--mode")).toBeLessThan(help.indexOf("--cwd"));
  });

  it("refuses an unknown mode", async () => {
    const c = await make();
    expect(await main(["spawn", "claude", "--mode", "loud", "--yes"], c)).toBe(2);
    expect(c.errText()).toContain('"loud" is not a spawn mode');
  });

  it("wins over the old flags", async () => {
    const c = await make();
    // --acp with --one-shot is an error on its own; with --mode window it is ignored and the run
    // goes on to the next check (the CLI is not installed in the test context).
    c.exec = async () => ({ code: 1, stdout: "" });
    expect(
      await main(["spawn", "claude", "--mode", "window", "--acp", "--one-shot", "--yes"], c),
    ).toBe(1);
    expect(c.errText()).not.toContain("not both");
  });
});
