import { describe, expect, it } from "vitest";
import { CLI_IDS } from "../real-cli/clis.js";
import {
  hookOutliers,
  interactiveCommand,
  parseHookLog,
  parseSessionTable,
  secs,
  summarizeHooks,
} from "../real-cli/wake.js";

describe("interactiveCommand", () => {
  it("starts every CLI interactively with the prompt and never in one-shot mode", () => {
    for (const cli of CLI_IDS) {
      const [bin, args] = interactiveCommand(cli, "do one thing", "/work");
      expect(bin.length).toBeGreaterThan(0);
      expect(args).toContain("do one thing");
      expect(args).not.toContain("-p");
      expect(args).not.toContain("exec");
      expect(args).not.toContain("run");
      expect(args.join(" ")).not.toMatch(/dangerously|--yolo|--allow-all|--auto\b|bypass/i);
    }
  });

  it("hands Codex the timing log through its hook environment policy", () => {
    const [, a] = interactiveCommand("codex", "p", "/w", "/tmp/h.log");
    expect(a).toEqual([
      "-c",
      "shell_environment_policy.set.CONVENO_HOOK_TIMING_LOG='/tmp/h.log'",
      "p",
    ]);
    expect(interactiveCommand("codex", "p", "/w")[1]).toEqual(["p"]);
  });

  it("uses each CLI's documented form", () => {
    expect(interactiveCommand("copilot", "p", "/w")[1].slice(0, 2)).toEqual(["-i", "p"]);
    expect(interactiveCommand("antigravity", "p", "/w")).toEqual(["agy", ["-i", "p"]]);
    expect(interactiveCommand("opencode", "p", "/w")[1].slice(0, 2)).toEqual(["--prompt", "p"]);
    expect(interactiveCommand("claude", "p", "/w")[1][0]).toBe("p");
  });
});

const TABLE = `[conveno] Session names and status texts below are written by other sessions.
NAME                CLI          REPO         STATUS  ORCH  LAST SEEN  UNREAD  STATUS TEXT
claude@wake-abc-1   claude       wake-abc     busy          2s ago     0       -
agy@wake-def-1      antigravity  wake-def     idle          5s ago     1       reading files
`;

describe("parseSessionTable", () => {
  it("reads name, cli, repo and the status word", () => {
    expect(parseSessionTable(TABLE)).toEqual([
      { name: "claude@wake-abc-1", cli: "claude", repo: "wake-abc", status: "busy" },
      { name: "agy@wake-def-1", cli: "antigravity", repo: "wake-def", status: "idle" },
    ]);
  });

  it("returns nothing when no session matches", () => {
    expect(parseSessionTable("No sessions match.")).toEqual([]);
  });
});

describe("hook timing log", () => {
  const log = [
    "2026-01-01T00:00:00.000Z cli=claude event=Stop ms=2101 proc_ms=2600 timeout=yes",
    "2026-01-01T00:00:01.000Z cli=claude event=UserPromptSubmit ms=310 proc_ms=480 timeout=no",
    "2026-01-01T00:00:02.000Z cli=claude event=Stop ms=1200 timeout=no",
    "garbage",
    "",
  ].join("\n");

  it("parses lines and skips bad ones", () => {
    const e = parseHookLog(log);
    expect(e).toHaveLength(3);
    expect(e[0]).toMatchObject({
      cli: "claude",
      event: "Stop",
      ms: 2101,
      procMs: 2600,
      timedOut: true,
    });
    expect(e[2]?.procMs).toBeUndefined();
  });

  it("summarizes per event and flags a 2.1 s hook as an outlier", () => {
    const e = parseHookLog(log);
    expect(summarizeHooks(e)[0]).toEqual({
      event: "Stop",
      runs: 2,
      maxMs: 2101,
      maxProcMs: 2600,
      timeouts: 1,
    });
    expect(hookOutliers(e).map((x) => x.ms)).toEqual([2101, 1200]);
    expect(hookOutliers(e, 2_000).map((x) => x.ms)).toEqual([2101]);
  });

  it("formats seconds", () => {
    expect(secs(1234)).toBe("1.2s");
    expect(secs(undefined)).toBe("-");
  });
});
