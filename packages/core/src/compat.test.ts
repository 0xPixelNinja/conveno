import { describe, expect, it } from "vitest";
import { CLAUDE_INBOX_MIN_VERSION } from "./claude-inbox.js";
import {
  ACP_ADAPTER_PINS,
  BUNDLED_COMPAT,
  type CliCompat,
  COMPAT,
  compareVersions,
  compatStatus,
  parseCompat,
  versionLabel,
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

const base = {
  schema: 2,
  tools: { codex: { minimum: "0.149.0" } },
  acpAdapters: { "@x/y": "1.0.0" },
};

describe("parseCompat", () => {
  it("reads schema 2", () => {
    const c = parseCompat({
      schema: 2,
      tools: {
        claude: {
          minimum: "2.1.224",
          minimumWindows: "2.1.239",
          broken: [
            { from: "2.1.300", through: "2.1.302", why: "Hooks stop.", platforms: ["win32"] },
          ],
        },
      },
      acpAdapters: { "@x/y": "1.0.0" },
    });
    expect(c?.tools.claude?.broken?.[0]?.through).toBe("2.1.302");
    expect(c?.acpAdapters["@x/y"]).toBe("1.0.0");
  });

  it("rejects anything malformed", () => {
    const bad: unknown[] = [
      null,
      "x",
      [],
      { ...base, schema: 1 },
      { ...base, tools: undefined },
      { ...base, acpAdapters: [] },
      { ...base, acpAdapters: { a: 1 } },
      { ...base, tools: { codex: { minimum: "soon" } } },
      { ...base, tools: { codex: { broken: "no" } } },
      { ...base, tools: { codex: { broken: [{ from: "1.0.0" }] } } },
      { ...base, tools: { codex: { broken: [{ from: "x", why: "y" }] } } },
      {
        ...base,
        tools: { codex: { broken: [{ from: "1.0.0", why: "y", platforms: ["amiga"] }] } },
      },
    ];
    for (const b of bad) expect(parseCompat(b), JSON.stringify(b)).toBeUndefined();
  });
});

describe("compatStatus", () => {
  const table: Partial<Record<"claude" | "codex", CliCompat>> = {
    codex: { minimum: "0.149.0" },
    claude: {
      minimum: "2.1.224",
      minimumWindows: "2.1.239",
      broken: [
        { from: "2.1.300", through: "2.1.302", why: "Hooks stop." },
        { from: "2.1.400", why: "Inbox is empty." },
        { from: "2.1.500", through: "2.1.510", why: "Windows only.", platforms: ["win32"] },
      ],
    },
  };
  const at = (v: string, platform = "linux") => compatStatus("claude", v, table, platform);

  it("is ok at the minimum and above, with nothing about newer versions", () => {
    expect(compatStatus("codex", "0.149.0", table)).toEqual({ kind: "ok" });
    expect(compatStatus("codex", "0.200.0", table)).toEqual({ kind: "ok" });
    expect(compatStatus("codex", "9.0.0", table)).toEqual({ kind: "ok" });
  });

  it("says too old below the minimum", () => {
    expect(compatStatus("codex", "0.148.9", table)).toEqual({ kind: "older", minimum: "0.149.0" });
  });

  it("uses minimumWindows only on Windows", () => {
    expect(at("2.1.230", "linux")).toEqual({ kind: "ok" });
    expect(at("2.1.230", "darwin")).toEqual({ kind: "ok" });
    expect(at("2.1.230", "win32")).toEqual({ kind: "older", minimum: "2.1.239" });
    expect(at("2.1.239", "win32")).toEqual({ kind: "ok" });
    expect(at("2.1.223", "linux")).toEqual({ kind: "older", minimum: "2.1.224" });
  });

  it("flags a broken range, ends included, and nothing outside it", () => {
    expect(at("2.1.299")).toEqual({ kind: "ok" });
    expect(at("2.1.300")).toEqual({ kind: "broken", why: "Hooks stop." });
    expect(at("2.1.301")).toEqual({ kind: "broken", why: "Hooks stop." });
    expect(at("2.1.302")).toEqual({ kind: "broken", why: "Hooks stop." });
    expect(at("2.1.303")).toEqual({ kind: "ok" });
  });

  it("treats a range with no through as that one version", () => {
    expect(at("2.1.400")).toEqual({ kind: "broken", why: "Inbox is empty." });
    expect(at("2.1.401")).toEqual({ kind: "ok" });
  });

  it("applies a range only on its platforms", () => {
    expect(at("2.1.505", "linux")).toEqual({ kind: "ok" });
    expect(at("2.1.505", "win32")).toEqual({ kind: "broken", why: "Windows only." });
  });

  it("has nothing to say without a version or a listed tool", () => {
    expect(compatStatus("codex", undefined, table)).toEqual({ kind: "unknown" });
    expect(compatStatus("codex", "dev", table)).toEqual({ kind: "unknown" });
    expect(compatStatus("grok", "1.0.0", table)).toEqual({ kind: "unknown" });
  });
});

describe("compat.json", () => {
  it("is valid schema 2 and lists every shipped tool with a minimum", () => {
    expect(BUNDLED_COMPAT.schema).toBe(2);
    for (const cli of ["claude", "codex", "opencode", "antigravity", "grok"] as const) {
      const entry = COMPAT[cli];
      expect(versionParts(entry?.minimum ?? ""), `${cli} minimum`).toBeDefined();
      expect(JSON.stringify(entry)).not.toContain("verified");
    }
  });

  it("pins the two ACP adapters", () => {
    expect(Object.keys(ACP_ADAPTER_PINS).sort()).toEqual([
      "@agentclientprotocol/claude-agent-acp",
      "@agentclientprotocol/codex-acp",
    ]);
  });
});

describe("Claude Code minimum", () => {
  // 2.1.331 is the oldest release the inbox wake was tested on (claude-inbox.ts), on every OS.
  it("is the inbox floor everywhere", () => {
    expect(COMPAT.claude?.minimum).toBe(CLAUDE_INBOX_MIN_VERSION);
    expect(COMPAT.claude?.minimumWindows).toBeUndefined();
    expect(compatStatus("claude", "2.1.330", COMPAT, "win32").kind).toBe("older");
  });
});

describe("Grok minimum", () => {
  // Grok Build 1 from 1.0.100 and Grok Build 2 (beta) from 2.0.5, until 2.0 is on the stable channel.
  it("accepts Grok 1 from 1.0.100 and Grok 2 from 2.0.5", () => {
    expect(compatStatus("grok", "1.0.99").kind).toBe("older");
    expect(compatStatus("grok", "1.0.100").kind).toBe("ok");
    expect(compatStatus("grok", "2.0.4").kind).toBe("broken");
    expect(compatStatus("grok", "2.0.5").kind).toBe("ok");
  });
});

describe("Codex minimum", () => {
  // 0.149.0 added `codex queue` for the idle wake; 0.157.0 starts Codex's shared background
  // server by itself, which is what lets Conveno see Codex waiting on the person (upstream
  // release notes rust-v0.149.0 #39092 and #39034, rust-v0.157.0 #47179).
  it("flags a Codex older than 0.157.0 and accepts that release", () => {
    expect(COMPAT.codex?.minimum).toBe("0.157.0");
    expect(compatStatus("codex", "0.156.0")).toEqual({ kind: "older", minimum: "0.157.0" });
    expect(compatStatus("codex", "0.157.0").kind).not.toBe("older");
  });
});

describe("versionLabel", () => {
  it("marks only a Grok Build 2 version as beta", () => {
    expect(versionLabel("grok", "2.0.13")).toBe("2.0.13 (beta)");
    expect(versionLabel("grok", "1.0.50")).toBe("1.0.50");
    expect(versionLabel("codex", "0.150.0")).toBe("0.150.0");
  });
});
