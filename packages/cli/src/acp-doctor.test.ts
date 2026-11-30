import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acpReadiness } from "./acp-doctor.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-acp-doctor-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const program = (name: string) => {
  const p = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
  writeFileSync(p, "");
  chmodSync(p, 0o755);
};

describe("doctor: ACP workers", () => {
  it("names the adapter package for Claude Code and Codex, and installs nothing", () => {
    program("opencode");
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    const rows = acpReadiness({ env, platform: process.platform }, ["claude", "codex", "opencode"]);
    expect(rows).toEqual([
      { cli: "claude", install: "npm i -g @agentclientprotocol/claude-agent-acp" },
      { cli: "codex", install: "npm i -g @agentclientprotocol/codex-acp" },
      { cli: "opencode", command: "opencode acp" },
    ]);
  });

  it("is ready once the adapter is on PATH", () => {
    program("codex-acp");
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    expect(acpReadiness({ env, platform: process.platform }, ["codex"])).toEqual([
      { cli: "codex", command: "codex-acp" },
    ]);
  });
});
