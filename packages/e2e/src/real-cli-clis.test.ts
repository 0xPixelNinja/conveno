import { describe, expect, it } from "vitest";
import {
  ABORT_ON,
  BIN,
  blockedReason,
  CLI_IDS,
  oneShot,
  parseCliList,
  replyText,
  signedOutReason,
  splitList,
  stepMatches,
  traceText,
  unknownStepEntries,
} from "../real-cli/clis.js";

const fail = { code: 1, out: "", err: "" };

describe("oneShot", () => {
  it("has a one-shot command for every CLI, with the prompt in it", () => {
    for (const cli of CLI_IDS) {
      const [bin, args] = oneShot(cli, "PROMPT");
      expect(bin).toBe(BIN[cli]);
      expect(args).toContain("PROMPT");
    }
  });
  it("uses each CLI's documented one-shot flag", () => {
    expect(oneShot("copilot", "x")[1].slice(0, 2)).toEqual(["-p", "x"]);
    expect(oneShot("antigravity", "x")).toEqual(["agy", ["-p", "x"]]);
    expect(oneShot("grok", "x")[1].slice(0, 2)).toEqual(["-p", "x"]);
    expect(oneShot("codex", "x")[1].slice(0, 2)).toEqual(["exec", "--skip-git-repo-check"]);
    expect(oneShot("opencode", "x")[1]).toEqual(["run", "x"]);
  });
  it("approves only the Conveno tools, and sleep when asked, for Claude Code", () => {
    expect(oneShot("claude", "x")[1].at(-1)).toBe("mcp__conveno");
    expect(oneShot("claude", "x", { canSleep: true })[1].at(-1)).toBe("mcp__conveno,Bash(sleep *)");
  });
  it("trusts the test folder in Copilot only when told which one", () => {
    expect(oneShot("copilot", "x")[1]).not.toContain("--add-dir");
    expect(oneShot("copilot", "x", { cwd: "/tmp/r" })[1].slice(-2)).toEqual([
      "--add-dir",
      "/tmp/r",
    ]);
  });
});

describe("parseCliList", () => {
  it("takes the conveno ids and the program name agy", () => {
    expect(parseCliList("claude, agy,grok,agy")).toEqual({
      ids: ["claude", "antigravity", "grok"],
      unknown: [],
    });
  });
  it("returns names it does not know apart", () => {
    expect(parseCliList("claude,gemini,")).toEqual({ ids: ["claude"], unknown: ["gemini"] });
  });
});

describe("replyText", () => {
  it("reads the result of Claude Code's JSON output and the plain output of the others", () => {
    const stream = [
      JSON.stringify({ type: "system", subtype: "init" }),
      JSON.stringify({ type: "result", subtype: "success", result: "GOT x" }),
    ].join("\n");
    expect(replyText("claude", { out: stream })).toBe("GOT x");
    expect(replyText("claude", { out: "not json" })).toBe("not json");
    expect(replyText("grok", { out: "plain" })).toBe("plain");
  });
});

describe("signedOutReason", () => {
  // The texts are what each real CLI printed on a machine with no login.
  it("recognises Claude Code's JSON error", () => {
    const out = JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" });
    expect(signedOutReason("claude", { ...fail, out })).toContain("Not logged in");
  });
  it("recognises Codex's 401", () => {
    const err =
      "ERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header";
    expect(signedOutReason("codex", { ...fail, err })).toContain("401 Unauthorized");
  });
  it("recognises Copilot, Grok and Antigravity", () => {
    expect(
      signedOutReason("copilot", { ...fail, err: "Error: No authentication information found." }),
    ).toContain("No authentication information found");
    expect(
      signedOutReason("grok", { ...fail, err: "Error: Not signed in. To authenticate ..." }),
    ).toContain("Not signed in");
    expect(
      signedOutReason("antigravity", {
        code: null,
        out: "",
        err: "Authentication required. Please visit the URL to log in:",
        aborted: true,
      }),
    ).toContain("Authentication required");
  });
  it("treats a timeout that printed the login text as signed out", () => {
    const r = {
      code: null,
      out: "",
      err: "Waiting for authentication (timeout 60s)...",
      timedOut: true,
    };
    expect(signedOutReason("antigravity", r)).toContain("Waiting for authentication");
  });
  it("never reports a run that succeeded, even if its answer mentions logging in", () => {
    expect(
      signedOutReason("grok", { code: 0, out: "Not signed in is what grok says", err: "" }),
    ).toBeNull();
  });
  it("returns null for a failure with another cause", () => {
    expect(signedOutReason("codex", { ...fail, err: "rate limit exceeded" })).toBeNull();
  });
  it("cuts the answer to the matching line", () => {
    const err = `noise\n${"x".repeat(400)} not signed in\nmore`;
    expect(signedOutReason("grok", { ...fail, err })?.length).toBeLessThanOrEqual(160);
  });
});

describe("ABORT_ON", () => {
  it("stops the CLIs that wait for a login", () => {
    expect(ABORT_ON.antigravity?.test("Authentication required. Please visit")).toBe(true);
    expect(ABORT_ON.codex?.test("unexpected status 401 Unauthorized")).toBe(true);
    expect(ABORT_ON.codex?.test("everything is fine")).toBe(false);
  });
});

describe("blockedReason", () => {
  const policy = "Third-party MCP servers are disabled by your organization's Copilot policy";
  it("finds the Copilot policy message in either stream, whatever the exit code", () => {
    expect(blockedReason("copilot", { out: "", err: `warn\n${policy}` })).toBe(policy);
    expect(blockedReason("copilot", { out: policy, err: "" })).toBe(policy);
  });
  it("is null for other output and for CLIs without such a message", () => {
    expect(blockedReason("copilot", { out: "ok", err: "" })).toBeNull();
    expect(blockedReason("claude", { out: policy, err: "" })).toBeNull();
  });
});

describe("--steps and --skip entries", () => {
  const ids = ["pair-claude-claude", "pair-copilot-claude", "auto-copilot", "acp-codex"];
  it("matches an id, a group or a CLI", () => {
    expect(stepMatches("pair-copilot-claude", "pair-copilot-claude")).toBe(true);
    expect(stepMatches("pair", "pair-copilot-claude")).toBe(true);
    expect(stepMatches("pair", "auto-copilot")).toBe(false);
    expect(stepMatches("copilot", "auto-copilot")).toBe(true);
    expect(stepMatches("copilot", "pair-claude-claude")).toBe(false);
    expect(stepMatches("agy", "pair-antigravity-claude")).toBe(true);
  });
  it("reports entries that name no step", () => {
    expect(unknownStepEntries(["copilot", "pair", "bogus"], ids)).toEqual(["bogus"]);
  });
  it("splits a list", () => {
    expect(splitList(" a, ,b ")).toEqual(["a", "b"]);
    expect(splitList(undefined)).toEqual([]);
  });
});

describe("Claude Code stream-json output", () => {
  const ev = (o: unknown) => JSON.stringify(o);
  const out = [
    ev({ type: "system", subtype: "init" }),
    ev({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "mcp__conveno__inbox", input: {} }] },
    }),
    ev({
      type: "user",
      message: { content: [{ type: "tool_result", content: [{ type: "text", text: "no mail" }] }] },
    }),
    '{"type":"assistant","mess',
  ].join("\n");
  it("has no reply for a run that was killed before its result", () => {
    expect(replyText("claude", { out })).toBe("");
  });
  it("lists the tool calls and results in order, and survives a half-written last line", () => {
    const t = traceText("claude", { out, err: "warn" });
    expect(t.indexOf("call mcp__conveno__inbox")).toBeGreaterThanOrEqual(0);
    expect(t.indexOf("no mail")).toBeGreaterThan(t.indexOf("call mcp__conveno__inbox"));
    expect(t).toContain("stderr: warn");
  });
  it("shows the end of the output for the other CLIs", () => {
    expect(traceText("grok", { out: "a".repeat(5000), err: "" }, 100)).toHaveLength(100);
  });
});
