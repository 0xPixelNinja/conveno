import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import claudeAdapter from "@conveno/adapter-claude";
import codexWithApproval from "@conveno/adapter-codex";
import { dataPaths, writeSettings } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { adaptersToWarm, type WarmRunner, warmAcpAdapters } from "./acp-warm.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const make = async (over: Parameters<typeof testCtx>[0] = {}, consent = true) => {
  const c = await testCtx({ env: {}, ...over });
  ctxs.push(c);
  if (consent) writeSettings(dataPaths(c.platform, c.dataDir).settings, { acpAdapterNpx: true });
  return c;
};

const fakeRunner = (code: number | null = 0) => {
  const calls: { file: string; args: string[] }[] = [];
  const runner: WarmRunner = {
    run: async (file, args) => {
      calls.push({ file, args });
      return code;
    },
  };
  return { runner, calls };
};

describe("which adapters setup gets ready", () => {
  it("is the pinned adapters of the chosen tools that have one, once the person allowed npx", async () => {
    const c = await make();
    expect(adaptersToWarm(c, ["claude", "codex", "opencode"])).toEqual([
      expect.stringMatching(/^@agentclientprotocol\/claude-agent-acp@\d+\.\d+\.\d+$/),
      expect.stringMatching(/^@agentclientprotocol\/codex-acp@\d+\.\d+\.\d+$/),
    ]);
    expect(adaptersToWarm(c, ["opencode", "grok"])).toEqual([]);
    expect(adaptersToWarm(c, ["codex"])).toHaveLength(1);
  });

  it("is nothing when the person did not allow npx", async () => {
    const c = await make({}, false);
    expect(adaptersToWarm(c, ["claude", "codex"])).toEqual([]);
  });

  it("skips an adapter that is already on PATH", async () => {
    // A real file on this machine's PATH: look it up the way this OS does.
    const c = await make({ platform: process.platform });
    const bin = join(c.root, "bin");
    mkdirSync(bin, { recursive: true });
    // Windows finds a program on PATH by its extension (PATHEXT).
    const win = c.platform === "win32";
    const file = join(bin, win ? "codex-acp.cmd" : "codex-acp");
    writeFileSync(file, win ? "@echo off\r\n" : "#!/bin/sh\n");
    chmodSync(file, 0o755);
    const withIt = { ...c, env: win ? { PATH: bin, PATHEXT: ".COM;.EXE;.CMD" } : { PATH: bin } };
    expect(adaptersToWarm(withIt, ["codex"])).toEqual([]);
    expect(adaptersToWarm(withIt, ["claude"])).toHaveLength(1);
  });
});

describe("warmAcpAdapters", () => {
  it("runs one npm exec per adapter with the pinned package, and reports ready", async () => {
    const c = await make();
    const { runner, calls } = fakeRunner(0);
    let started = 0;
    const r = await warmAcpAdapters(c, ["claude", "codex"], { runner, onStart: () => started++ });
    expect(r.status).toBe("ready");
    expect(started).toBe(1);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.file).toBe("npm");
      expect(call.args.slice(0, 2)).toEqual(["exec", "--yes"]);
      expect(call.args[2]).toMatch(/^--package=@agentclientprotocol\/[a-z-]+@\d+\.\d+\.\d+$/);
      expect(call.args.slice(3)).toEqual(["--", "node", "-e", "0"]);
    }
  });

  it("does nothing, and never says it started, when nothing is needed", async () => {
    const c = await make({}, false);
    const { runner, calls } = fakeRunner();
    let started = 0;
    const r = await warmAcpAdapters(c, ["claude"], { runner, onStart: () => started++ });
    expect(r).toEqual({ status: "none" });
    expect(started).toBe(0);
    expect(calls).toEqual([]);
  });

  it("is not an error when the download fails, is offline or times out", async () => {
    const c = await make();
    for (const code of [1, null]) {
      const r = await warmAcpAdapters(c, ["codex"], { runner: fakeRunner(code).runner });
      expect(r.status).toBe("failed");
    }
    const throwing: WarmRunner = {
      run: async () => {
        throw new Error("spawn npm ENOENT");
      },
    };
    expect((await warmAcpAdapters(c, ["codex"], { runner: throwing })).status).toBe("failed");
  });

  it("keeps going after one adapter fails", async () => {
    const c = await make();
    let n = 0;
    const runner: WarmRunner = { run: async () => (n++ === 0 ? 1 : 0) };
    const r = await warmAcpAdapters(c, ["claude", "codex"], { runner });
    expect(r).toMatchObject({ status: "failed", failed: [expect.stringContaining("claude")] });
    expect(n).toBe(2);
  });
});

describe("conveno init: getting workers ready", () => {
  const codexAdapter = { ...codexWithApproval, optional: [] };
  const exec = async (cmd: string, args: string[]) => {
    if ((cmd === "claude" || cmd === "codex") && args[0] === "--version") {
      return { code: 0, stdout: "2.1.4\n" };
    }
    if (cmd === "claude" || cmd === "codex") return { code: 1, stdout: "" };
    throw new Error(`spawn ${cmd} ENOENT`);
  };

  it("fetches the adapters after setup when npx is allowed, and never fails setup", async () => {
    const { runner, calls } = fakeRunner(1);
    const c = await make({ adapters: [claudeAdapter, codexAdapter], exec, warmRunner: runner });
    expect(await main(["init", "--yes", "--acp-adapters"], c)).toBe(0);
    expect(calls.length).toBe(2);
    expect(c.outText()).toContain("Getting helpers ready");
    expect(c.outText()).toContain("They download the first time one starts");
  });

  it("says they are ready when the download works", async () => {
    const { runner } = fakeRunner(0);
    const c = await make({ adapters: [claudeAdapter, codexAdapter], exec, warmRunner: runner });
    expect(await main(["init", "--yes", "--acp-adapters"], c)).toBe(0);
    expect(c.outText()).toContain("Helpers are ready.");
  });

  it("does not get a too-old tool ready, and does not call helpers ready", async () => {
    const { runner, calls } = fakeRunner(0);
    const c = await make({
      adapters: [codexAdapter],
      exec,
      warmRunner: runner,
      compat: { codex: { minimum: "3.0.0" } },
    });
    expect(await main(["init", "--yes", "--acp-adapters", "--cli", "codex"], c)).toBe(0);
    expect(calls).toEqual([]);
    expect(c.outText()).not.toContain("Helpers are ready.");
    expect(c.outText()).toMatch(/! codex\s+Codex\s+2\.1\.4\s+too old, needs 3\.0\.0 or newer/);
    expect(c.outText()).not.toMatch(/✓ codex\s+Codex/);
  });

  it("does not download without the person's yes", async () => {
    const { runner, calls } = fakeRunner(0);
    const c = await make(
      { adapters: [claudeAdapter, codexAdapter], exec, warmRunner: runner },
      false,
    );
    expect(await main(["init", "--yes", "--no-acp-adapters"], c)).toBe(0);
    expect(calls).toEqual([]);
    expect(c.outText()).not.toContain("Getting helpers ready");
  });
});
