import { readFile } from "node:fs/promises";
import { join } from "node:path";
import claudeAdapter from "@conveno/adapter-claude";
import { dataPaths, readSettings } from "@conveno/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helpText, main } from "./main.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const runTui = vi.fn(async (_ctx: unknown, _opts?: unknown) => 0);
vi.mock("./tui/run.js", () => ({
  runTui: (ctx: unknown, opts?: unknown) => runTui(ctx, opts),
}));

const ctxs: TestCtx[] = [];
const make = async (over: Parameters<typeof testCtx>[0] = {}) => {
  const c = await testCtx({ adapters: [claudeAdapter], ...over });
  ctxs.push(c);
  return c;
};
afterEach(async () => {
  runTui.mockClear();
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const execClaude = async (_cmd: string, args: string[]) =>
  args[0] === "--version" ? { code: 0, stdout: "2.1.4\n" } : { code: 1, stdout: "" };

describe("help", () => {
  it("groups the commands: app, everyday, then technical", async () => {
    const c = await make();
    const text = helpText(c);
    for (const shown of [
      "conveno ",
      "setup",
      "status",
      "send",
      "uninstall",
      "--help",
      "--version",
    ]) {
      expect(text).toContain(shown);
    }
    for (const technical of [
      "rename",
      "lead",
      "spawn",
      "stop",
      "devices",
      "relay",
      "doctor",
      "login",
      "logout",
      "account",
      "daemon",
    ]) {
      expect(text, technical).toMatch(
        new RegExp(`For scripts and technical users[\\s\\S]*\\n  ${technical}\\b`),
      );
    }
    for (const internal of ["init", "mcp", "hook"]) {
      expect(text, internal).not.toMatch(new RegExp(`^  ${internal}\\b`, "m"));
    }
    expect(text.indexOf("The app")).toBeLessThan(text.indexOf("Everyday commands"));
    expect(text.indexOf("Everyday commands")).toBeLessThan(text.indexOf("For scripts"));
  });

  it("still answers --help for a hidden command", async () => {
    const c = await make();
    expect(await main(["doctor", "--help"], c)).toBe(0);
    expect(c.outText()).toContain("Usage: conveno doctor");
  });

  it("still suggests a hidden command for a typo", async () => {
    const c = await make();
    expect(await main(["docter"], c)).toBe(2);
    expect(c.errText()).toContain("Did you mean doctor?");
  });
});

describe("conveno setup", () => {
  it("opens the onboarding in a terminal without --yes", async () => {
    const c = await make({ interactive: true });
    expect(await main(["setup"], c)).toBe(0);
    expect(runTui).toHaveBeenCalledWith(c, { start: "setup" });
  });

  it("does the same as init --yes without a terminal, and saves --lead", async () => {
    const viaInit = await make({ exec: execClaude });
    expect(await main(["init", "--yes"], viaInit)).toBe(0);
    const viaSetup = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--lead", "claude"], viaSetup)).toBe(0);
    expect(runTui).not.toHaveBeenCalled();
    expect(await readFile(join(viaSetup.home, ".claude.json"), "utf8")).toBe(
      await readFile(join(viaInit.home, ".claude.json"), "utf8"),
    );
    expect(readSettings(dataPaths(viaSetup.platform, viaSetup.dataDir).settings).leadCli).toBe(
      "claude",
    );
    expect(viaSetup.outText()).toContain("Claude Code will lead");
    expect(viaSetup.outText()).toContain("Looking for AI tools");
  });

  it("needs --yes without a terminal, as init does", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup"], c)).toBe(2);
    expect(c.errText()).toContain("conveno setup --yes");
  });

  it("rejects an unknown --lead before changing anything", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--lead", "vim"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown AI tool "vim"');
    expect(readSettings(dataPaths(c.platform, c.dataDir).settings).leadCli).toBeUndefined();
  });

  it("does not save --lead on a dry run", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--dry-run", "--lead", "claude"], c)).toBe(0);
    expect(readSettings(dataPaths(c.platform, c.dataDir).settings).leadCli).toBeUndefined();
  });
});

describe("conveno setup --helper-access", () => {
  const settings = (c: TestCtx) => readSettings(dataPaths(c.platform, c.dataDir).settings);

  it("saves the level for scripts", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--helper-access", "read"], c)).toBe(0);
    expect(settings(c).workerAccess).toBe("read");
    expect(c.outText()).toContain("Helpers get read access.");
  });

  it("still takes the old name --worker-access, and keeps it out of the help", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--worker-access", "edit"], c)).toBe(0);
    expect(settings(c).workerAccess).toBe("edit");
    const h = await make({ exec: execClaude });
    expect(await main(["setup", "--help"], h)).toBe(0);
    expect(h.outText()).toContain("--helper-access");
    expect(h.outText()).not.toContain("worker-access");
  });

  it("keeps the saved level with --yes and does not write the default", async () => {
    const kept = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--helper-access", "full"], kept)).toBe(0);
    expect(await main(["setup", "--yes"], kept)).toBe(0);
    expect(settings(kept).workerAccess).toBe("full");
    const fresh = await make({ exec: execClaude });
    expect(await main(["setup", "--yes"], fresh)).toBe(0);
    expect(settings(fresh).workerAccess).toBeUndefined();
  });

  it("rejects an unknown level before changing anything", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--yes", "--helper-access", "root"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown helper access "root"');
    expect(settings(c).workerAccess).toBeUndefined();
  });

  it("does not save on a dry run", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["setup", "--dry-run", "--helper-access", "read"], c)).toBe(0);
    expect(settings(c).workerAccess).toBeUndefined();
  });

  it("is saved before the walk-through so it starts on that level", async () => {
    const c = await make({ interactive: true });
    expect(await main(["setup", "--helper-access", "full"], c)).toBe(0);
    expect(settings(c).workerAccess).toBe("full");
    expect(runTui).toHaveBeenCalled();
  });
});

describe("conveno uninstall and the background service", () => {
  it("stops a running service first, then removes Conveno", async () => {
    // The test daemon runs in this process, so its pid never dies: say it is gone once it stops.
    const c = await make({ exec: execClaude, isAlive: () => false });
    expect(await main(["init", "--yes"], c)).toBe(0);
    const d = await startTestDaemon(c);
    try {
      c.stdout.length = 0;
      const code = await main(["uninstall", "--yes"], c);
      expect(code).toBe(0);
      const out = c.outText();
      expect(out).toContain("Stopped Conveno's background service");
      expect(out.indexOf("Stopped Conveno's background service")).toBeLessThan(
        out.indexOf("Done."),
      );
      c.stdout.length = 0;
      expect(await main(["daemon", "status"], c)).toBe(1);
      expect(c.outText()).toContain("daemon not running");
    } finally {
      await d.stop().catch(() => undefined);
    }
  });

  it("says nothing about the service when none is running", async () => {
    const c = await make({ exec: execClaude });
    expect(await main(["init", "--yes"], c)).toBe(0);
    c.stdout.length = 0;
    expect(await main(["uninstall", "--yes"], c)).toBe(0);
    expect(c.outText()).not.toMatch(/background service|daemon/i);
  });
});
