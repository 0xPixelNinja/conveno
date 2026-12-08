import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSettings } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acpDoctorLines, acpReadiness } from "./acp-doctor.js";
import { testCtx } from "./test-utils.js";

let dir: string;
const dataDir = () => join(dir, "data");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-acp-doctor-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const program = (name: string) => {
  const p = join(dir, process.platform === "win32" ? `${name}.cmd` : name);
  writeFileSync(p, "");
  chmodSync(p, 0o755);
};

describe("doctor: helpers", () => {
  it("names the adapter package for Claude Code and Codex, and installs nothing", () => {
    program("opencode");
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    const rows = acpReadiness({ env, platform: process.platform, dataDir: dataDir() }, [
      "claude",
      "codex",
      "opencode",
    ]);
    expect(rows).toEqual([
      { cli: "claude", install: "npm i -g @agentclientprotocol/claude-agent-acp@0.112.0" },
      { cli: "codex", install: "npm i -g @agentclientprotocol/codex-acp@2.12.0" },
      { cli: "opencode", command: "opencode acp", adapter: "path:opencode" },
    ]);
  });

  it("is ready once the adapter is on PATH", () => {
    program("codex-acp");
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    expect(
      acpReadiness({ env, platform: process.platform, dataDir: dataDir() }, ["codex"]),
    ).toEqual([{ cli: "codex", command: "codex-acp", adapter: "path:codex-acp" }]);
  });

  it("is ready on demand once the user allowed npx and npx is on PATH", () => {
    program("npx");
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    writeSettings(join(dataDir(), "settings.json"), { acpAdapterNpx: true });
    const [row] = acpReadiness({ env, platform: process.platform, dataDir: dataDir() }, ["codex"]);
    expect(row).toMatchObject({
      cli: "codex",
      command: "npx -y @agentclientprotocol/codex-acp@2.12.0",
      adapter: "npx:@agentclientprotocol/codex-acp@2.12.0",
      onDemand: true,
    });
  });

  it("says npx is missing when it was allowed and is not there", () => {
    const env = { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" };
    writeSettings(join(dataDir(), "settings.json"), { acpAdapterNpx: true });
    const [row] = acpReadiness({ env, platform: process.platform, dataDir: dataDir() }, ["codex"]);
    expect(row).toMatchObject({ cli: "codex", noNpx: true });
    expect(row?.command).toBeUndefined();
  });

  it("prints the lines doctor shows", async () => {
    program("npx");
    const c = await testCtx({
      platform: process.platform,
      env: { PATH: dir, Path: dir, PATHEXT: ".CMD;.EXE" },
      dataDir: dataDir(),
    });
    try {
      const missing = acpDoctorLines(c, ["claude"]).join("\n");
      expect(missing).toContain("turn on Helper downloads under Helper settings");
      expect(missing).toContain(
        "install the adapter yourself: npm i -g @agentclientprotocol/claude-agent-acp@",
      );
      expect(missing).not.toContain("run conveno setup");
      expect(missing).toContain(
        "Adapters are third-party npm packages, fetched by npx on first use.",
      );
      expect(missing).not.toContain("does not install");

      writeSettings(join(dataDir(), "settings.json"), { acpAdapterNpx: true });
      const ready = acpDoctorLines(c, ["codex"]).join("\n");
      expect(ready).toContain("ready: npx -y @agentclientprotocol/codex-acp@");
      expect(ready).toContain("(on demand; the first start downloads the package");
    } finally {
      await c.cleanup();
    }
  });
});
