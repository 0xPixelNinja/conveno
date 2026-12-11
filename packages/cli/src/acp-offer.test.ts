import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import claudeAdapter from "@conveno/adapter-claude";
import codexWithApproval from "@conveno/adapter-codex";
import { dataPaths, readSettings } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

// These tests are about the ACP offer, not Codex's approval question.
const codexAdapter = { ...codexWithApproval, optional: [] };

const versions: Record<string, string> = { claude: "2.1.4", codex: "codex-cli 0.172.0" };
const exec = async (cmd: string, args: string[]) => {
  const v = versions[cmd];
  if (v && args[0] === "--version") return { code: 0, stdout: `${v}\n` };
  if (v) return { code: 1, stdout: "" };
  throw new Error(`spawn ${cmd} ENOENT`);
};

/** Interactive context. `answers` is what the user says to each question, in order. */
async function make(answers: boolean[], over: Parameters<typeof testCtx>[0] = {}) {
  const asked: string[] = [];
  const c = await testCtx({
    adapters: [claudeAdapter, codexAdapter],
    exec,
    interactive: true,
    confirm: async (q) => {
      asked.push(q);
      return answers.shift() ?? false;
    },
    ...over,
  });
  ctxs.push(c);
  return { c, asked };
}

// The saved tool choice is not what these tests are about.
const settings = (c: TestCtx) => {
  const { tools: _tools, ...rest } = readSettings(dataPaths(c.platform, c.dataDir).settings);
  return rest;
};
const OFFER = "Let helpers fetch these adapters with npx?";

describe("init: offering the ACP adapters", () => {
  it("asks once for everything it found, and keeps a yes", async () => {
    const { c, asked } = await make([true, true]);
    expect(await main(["init"], c)).toBe(0);
    expect(asked).toEqual(["Apply these changes?", OFFER]);
    expect(settings(c)).toEqual({ acpAdapterNpx: true });
    const out = c.outText();
    expect(out).toMatch(/@agentclientprotocol\/claude-agent-acp@\d+\.\d+\.\d+/);
    expect(out).toMatch(/@agentclientprotocol\/codex-acp@\d+\.\d+\.\d+/);
    expect(out).toContain("third-party npm packages");
  });

  it("does not ask again on the next run", async () => {
    const first = await make([true, true]);
    expect(await main(["init"], first.c)).toBe(0);
    const again = await make([true, true], {
      home: first.c.home,
      dataDir: first.c.dataDir,
    });
    expect(await main(["init"], again.c)).toBe(0);
    expect(again.c.outText()).toContain("Nothing to change");
    expect(again.asked).toEqual([]);
  });

  it("keeps a no, prints how to install by hand, and does not ask again", async () => {
    const { c, asked } = await make([true, false]);
    expect(await main(["init"], c)).toBe(0);
    expect(asked).toEqual(["Apply these changes?", OFFER]);
    expect(settings(c)).toEqual({ acpAdapterNpx: false });
    const out = c.outText();
    expect(out).toMatch(/npm i -g @agentclientprotocol\/codex-acp@\d+\.\d+\.\d+/);
    expect(out).toMatch(/npx -y @agentclientprotocol\/codex-acp@\d+\.\d+\.\d+/);
    expect(out).toMatch(/npm i -g @agentclientprotocol\/claude-agent-acp@\d+\.\d+\.\d+/);

    const again = await make([], { home: c.home, dataDir: c.dataDir });
    expect(await main(["init"], again.c)).toBe(0);
    expect(again.asked).toEqual([]);
    expect(settings(again.c)).toEqual({ acpAdapterNpx: false });
  });

  it("names only the CLIs that are installed", async () => {
    const { c } = await make([true, false], {
      exec: async (cmd, args) => {
        if (cmd === "claude" && args[0] === "--version") return { code: 0, stdout: "2.1.4\n" };
        if (cmd === "claude") return { code: 1, stdout: "" };
        throw new Error(`spawn ${cmd} ENOENT`);
      },
    });
    expect(await main(["init"], c)).toBe(0);
    expect(c.outText()).not.toContain("codex-acp");
    expect(c.outText()).toContain("claude-agent-acp");
  });

  it("--yes takes the wizard's default: asks nothing and allows the adapters", async () => {
    const { c, asked } = await make([]);
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(settings(c)).toEqual({ acpAdapterNpx: true });
    expect(c.outText()).toContain("Allowed.");
    expect(c.outText()).toContain("conveno setup --no-acp-adapters");
  });

  it("--yes with --no-acp-adapters leaves them off", async () => {
    const { c, asked } = await make([]);
    expect(await main(["init", "--yes", "--no-acp-adapters"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(settings(c)).toEqual({ acpAdapterNpx: false });
  });

  it("--yes keeps an earlier answer", async () => {
    const first = await make([true, false]);
    expect(await main(["init"], first.c)).toBe(0);
    const again = await make([], { home: first.c.home, dataDir: first.c.dataDir });
    expect(await main(["init", "--yes"], again.c)).toBe(0);
    expect(settings(again.c)).toEqual({ acpAdapterNpx: false });
  });

  it("asks nothing without a terminal and takes the default", async () => {
    const { c, asked } = await make([], { interactive: false });
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(settings(c)).toEqual({ acpAdapterNpx: true });
  });

  it("--acp-adapters answers yes without asking, and replaces an earlier no", async () => {
    const first = await make([true, false]);
    expect(await main(["init"], first.c)).toBe(0);
    expect(settings(first.c)).toEqual({ acpAdapterNpx: false });

    const again = await make([], { home: first.c.home, dataDir: first.c.dataDir });
    expect(await main(["init", "--acp-adapters"], again.c)).toBe(0);
    expect(again.asked).toEqual([]);
    expect(settings(again.c)).toEqual({ acpAdapterNpx: true });
  });

  it("--no-acp-adapters answers no without asking and prints the manual commands", async () => {
    const { c, asked } = await make([true]);
    expect(await main(["init", "--no-acp-adapters"], c)).toBe(0);
    expect(asked).toEqual(["Apply these changes?"]);
    expect(settings(c)).toEqual({ acpAdapterNpx: false });
    expect(c.outText()).toMatch(/npm i -g @agentclientprotocol\/codex-acp@/);
  });

  // The test context pins platform "linux", whose PATH is split on ":" and breaks a Windows path.
  it.skipIf(process.platform === "win32")(
    "does not ask when the adapter is already on PATH",
    async () => {
      const { c, asked } = await make([true, true]);
      const bin = join(c.root, "bin");
      mkdirSync(bin, { recursive: true });
      for (const name of ["claude-agent-acp", "codex-acp"]) {
        writeFileSync(join(bin, name), "");
        chmodSync(join(bin, name), 0o755);
      }
      c.env = { PATH: bin };
      expect(await main(["init"], c)).toBe(0);
      expect(asked).toEqual(["Apply these changes?"]);
      expect(settings(c)).toEqual({});
    },
  );

  it("refuses both flags at once", async () => {
    const { c } = await make([]);
    expect(await main(["init", "--acp-adapters", "--no-acp-adapters"], c)).toBe(2);
    expect(c.errText()).toContain("not both");
  });

  it("writes nothing on --dry-run", async () => {
    const { c, asked } = await make([]);
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(settings(c)).toEqual({});
  });
});
