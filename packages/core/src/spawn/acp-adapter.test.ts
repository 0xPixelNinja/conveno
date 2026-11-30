import { describe, expect, it } from "vitest";
import { ACP_ADAPTER_PINS } from "../compat.js";
import {
  acpOverrideVar,
  adapterInstallCommand,
  adapterNpxCommand,
  resolveAcpProgram,
} from "./acp-adapter.js";
import { findOnPath, planProgram } from "./command.js";
import { SPAWN_TABLE } from "./table.js";

const codex = SPAWN_TABLE.codex?.acp;
if (!codex) throw new Error("codex has no ACP entry");
const pkg = "@agentclientprotocol/codex-acp";
const pin = `${pkg}@${ACP_ADAPTER_PINS[pkg]}`;

const on =
  (...names: string[]) =>
  (n: string) =>
    names.includes(n) ? `/bin/${n}` : undefined;

describe("adapter pins", () => {
  it("pins every adapter package in the spawn table to an exact version", () => {
    for (const [cli, spec] of Object.entries(SPAWN_TABLE)) {
      const p = spec.acp?.adapterPackage;
      if (!p) continue;
      expect(ACP_ADAPTER_PINS[p], `${cli} ${p}`).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});

describe("resolveAcpProgram", () => {
  it("prefers the adapter on PATH, even when npx is allowed", () => {
    const r = resolveAcpProgram("codex", codex, {
      env: {},
      which: on("codex-acp", "npx"),
      npxConsent: true,
    });
    expect(r).toEqual({
      ok: true,
      run: { program: "/bin/codex-acp", args: [], source: "path:codex-acp" },
    });
  });

  it("runs the pinned package with npx when the user allowed it", () => {
    const r = resolveAcpProgram("codex", codex, { env: {}, which: on("npx"), npxConsent: true });
    expect(r).toEqual({
      ok: true,
      run: { program: "/bin/npx", args: ["-y", pin], source: `npx:${pin}` },
    });
  });

  it("fails with nothing to run when the user did not allow npx", () => {
    expect(
      resolveAcpProgram("codex", codex, { env: {}, which: on("npx"), npxConsent: false }),
    ).toEqual({ ok: false, reason: "missing" });
  });

  it("says npx is missing when it was allowed but is not on PATH", () => {
    expect(resolveAcpProgram("codex", codex, { env: {}, which: on(), npxConsent: true })).toEqual({
      ok: false,
      reason: "no-npx",
    });
  });

  it("never uses npx for a CLI whose ACP server ships with it", () => {
    const opencode = SPAWN_TABLE.opencode?.acp;
    if (!opencode) throw new Error("no opencode ACP entry");
    expect(
      resolveAcpProgram("opencode", opencode, { env: {}, which: on("npx"), npxConsent: true }),
    ).toEqual({ ok: false, reason: "missing" });
  });

  it("lets CONVENO_ACP_<CLI>_CMD replace everything, with its arguments", () => {
    expect(acpOverrideVar("codex")).toBe("CONVENO_ACP_CODEX_CMD");
    const r = resolveAcpProgram("codex", codex, {
      env: { CONVENO_ACP_CODEX_CMD: "my-acp --stdio" },
      which: on("my-acp", "codex-acp"),
      npxConsent: false,
    });
    expect(r).toEqual({
      ok: true,
      run: { program: "/bin/my-acp", args: ["--stdio"], source: "override:my-acp --stdio" },
    });
  });

  it("falls through when the override names nothing that exists", () => {
    const r = resolveAcpProgram("codex", codex, {
      env: { CONVENO_ACP_CODEX_CMD: "gone" },
      which: on("codex-acp"),
      npxConsent: false,
    });
    expect(r).toMatchObject({ ok: true, run: { source: "path:codex-acp" } });
  });

  it("finds npx.cmd on Windows and plans it through cmd.exe", () => {
    const files = new Set(["c:\\node\\npx.cmd"]);
    const env = { Path: "C:\\node", PATHEXT: ".EXE;.CMD", ComSpec: "cmd.exe" };
    const r = resolveAcpProgram("codex", codex, {
      env,
      which: (n) => findOnPath(n, env, "win32", (p) => files.has(p.toLowerCase())),
      npxConsent: true,
    });
    if (!r.ok) throw new Error("not resolved");
    expect(r.run.program.toLowerCase()).toBe("c:\\node\\npx.cmd");
    const plan = planProgram(r.run.program, [...r.run.args, ...codex.args], {
      platform: "win32",
      env,
      io: { isFile: (p) => files.has(p.toLowerCase()), readFile: () => "@echo off\r\n" },
    });
    expect(plan.file).toBe("cmd.exe");
    expect(plan.args.join(" ").toLowerCase()).toContain("npx.cmd");
    expect(plan.args.join(" ")).toContain(pin);
  });
});

describe("manual commands", () => {
  it("name the pinned version", () => {
    expect(adapterInstallCommand(pkg)).toBe(`npm i -g ${pin}`);
    expect(adapterNpxCommand(pkg)).toBe(`npx -y ${pin}`);
  });
});
