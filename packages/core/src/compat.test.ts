import { describe, expect, it } from "vitest";
import {
  COMPAT,
  type CompatResult,
  compareVersions,
  compatIssueTitle,
  compatStatus,
  decideCompat,
  versionParts,
} from "./compat.js";

describe("compareVersions", () => {
  it("orders dotted numbers numerically, not as text", () => {
    expect(compareVersions("2.1.332", "2.1.40")).toBeGreaterThan(0);
    expect(compareVersions("0.99.1", "0.172.0")).toBeLessThan(0);
    expect(compareVersions("1.0.117", "1.0.117")).toBe(0);
  });

  it("treats a missing part as zero", () => {
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("1.2", "1.2.1")).toBeLessThan(0);
  });

  it("ignores a suffix and a leading v", () => {
    expect(compareVersions("2026.11.22-e9042b2", "2026.11.22-aaaaaaa")).toBe(0);
    expect(compareVersions("2026.11.23-0000000", "2026.11.22-e9042b2")).toBeGreaterThan(0);
    expect(compareVersions("v2.4.3", "2.4.3")).toBe(0);
    expect(compareVersions("0.173.0-alpha.3", "0.172.0")).toBeGreaterThan(0);
  });

  it("returns undefined when a side has no version", () => {
    expect(compareVersions("latest", "1.0.0")).toBeUndefined();
    expect(compareVersions("1.0.0", "")).toBeUndefined();
    expect(versionParts("nightly")).toBeUndefined();
  });
});

describe("compatStatus", () => {
  const table = { codex: { verified: "0.172.0", minimum: "0.150.0" } };

  it("is ok from the minimum up to the verified version", () => {
    expect(compatStatus("codex", "0.150.0", table)).toEqual({ kind: "ok" });
    expect(compatStatus("codex", "0.160.2", table)).toEqual({ kind: "ok" });
    expect(compatStatus("codex", "0.172.0", table)).toEqual({ kind: "ok" });
  });

  it("is newer above the verified version", () => {
    expect(compatStatus("codex", "0.172.1", table)).toEqual({
      kind: "newer",
      verified: "0.172.0",
      minor: false,
    });
    expect(compatStatus("codex", "0.173.0", table)).toEqual({
      kind: "newer",
      verified: "0.172.0",
      minor: true,
    });
    expect(compatStatus("codex", "1.0.0", table)).toEqual({
      kind: "newer",
      verified: "0.172.0",
      minor: true,
    });
  });

  it("is never older when the CLI has no minimum", () => {
    expect(compatStatus("codex", "0.1.0", { codex: { verified: "0.172.0" } })).toEqual({
      kind: "ok",
    });
  });
  it("is older below the minimum", () => {
    expect(compatStatus("codex", "0.149.9", table)).toEqual({ kind: "older", minimum: "0.150.0" });
  });

  it("is unknown without a version or an entry", () => {
    expect(compatStatus("codex", undefined, table)).toEqual({ kind: "unknown" });
    expect(compatStatus("codex", "dev", table)).toEqual({ kind: "unknown" });
    expect(compatStatus("claude", "1.0.0", table)).toEqual({ kind: "unknown" });
  });
});

describe("compat.json", () => {
  it("lists every shipped CLI, with a verified version at or above its minimum", () => {
    const shipped = ["claude", "codex", "opencode", "antigravity", "grok"] as const;
    for (const cli of shipped) {
      const entry = COMPAT[cli];
      expect(entry, cli).toBeDefined();
      expect(versionParts(entry?.verified ?? ""), `${cli} verified is a version`).toBeDefined();
      if (entry?.minimum === undefined) continue;
      const order = compareVersions(entry.verified, entry.minimum);
      expect(order, `${cli} verified and minimum are versions`).toBeDefined();
      expect(order ?? -1, `${cli} verified >= minimum`).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("decideCompat", () => {
  const table = {
    claude: { verified: "2.1.332", minimum: "2.1.332" },
    codex: { verified: "0.172.0", minimum: "0.172.0" },
  };
  const pass = (cli: "claude" | "codex", os: string, version: string): CompatResult => ({
    cli,
    os,
    version,
    ok: true,
  });

  it("bumps a CLI that passed everywhere on a newer version", () => {
    const rs = [pass("codex", "linux", "0.173.0"), pass("codex", "windows", "0.173.0")];
    expect(decideCompat(rs, table)).toEqual([{ kind: "bump", cli: "codex", version: "0.173.0" }]);
  });

  it("bumps to the lowest version when the OSes got different ones", () => {
    const rs = [pass("codex", "linux", "0.174.0"), pass("codex", "windows", "0.173.0")];
    expect(decideCompat(rs, table)).toEqual([{ kind: "bump", cli: "codex", version: "0.173.0" }]);
  });

  it("only resolves old issues when the version is already verified", () => {
    expect(decideCompat([pass("codex", "linux", "0.172.0")], table)).toEqual([
      { kind: "resolve", cli: "codex" },
    ]);
  });

  it("opens an issue, and does not bump, when any OS fails", () => {
    const bad: CompatResult = {
      cli: "codex",
      os: "windows",
      version: "0.173.0",
      ok: false,
      failedCheck: "hooks",
    };
    const [action] = decideCompat([pass("codex", "linux", "0.173.0"), bad], table);
    expect(action).toMatchObject({
      kind: "issue",
      cli: "codex",
      version: "0.173.0",
      check: "hooks",
    });
  });

  it("names a failed install by `latest` when no version is known", () => {
    const bad: CompatResult = { cli: "claude", os: "linux", ok: false, failedCheck: "install" };
    const [action] = decideCompat([bad], table);
    expect(action).toMatchObject({ kind: "issue", version: "latest", check: "install" });
    expect(compatIssueTitle("claude", "latest", "install")).toBe(
      "compat: claude latest breaks install",
    );
  });

  it("decides each CLI on its own", () => {
    const bad: CompatResult = {
      cli: "claude",
      os: "linux",
      version: "2.2.0",
      ok: false,
      failedCheck: "mcp-list",
    };
    const actions = decideCompat([bad, pass("codex", "linux", "0.173.0")], table);
    expect(actions.map((a) => `${a.kind}:${a.cli}`)).toEqual(["issue:claude", "bump:codex"]);
  });
});
