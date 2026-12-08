import { describe, expect, it } from "vitest";
import { hookSkipped } from "./hook-skip.js";

describe("hookSkipped", () => {
  it("skips every hook in an ACP helper", () => {
    for (const cli of ["claude", "codex", "grok", "opencode", "antigravity"]) {
      expect(hookSkipped(["hook", cli, "Stop"], { CONVENO_ACP_WORKER: "1" })).toBe(true);
    }
  });

  it("skips only Claude's hooks when Grok runs them", () => {
    const env = { GROK_HOOK_EVENT: "Stop", GROK_SESSION_ID: "x" };
    expect(hookSkipped(["hook", "claude", "Stop"], env)).toBe(true);
    expect(hookSkipped(["hook", "grok", "Stop"], env)).toBe(false);
    expect(hookSkipped(["hook", "codex", "Stop"], env)).toBe(false);
  });

  it("runs hooks otherwise, and leaves other commands alone", () => {
    expect(hookSkipped(["hook", "claude", "Stop"], {})).toBe(false);
    expect(hookSkipped(["hook", "claude", "Stop"], { CONVENO_ACP_WORKER: "" })).toBe(false);
    // The helper's own MCP server and every other command are not hooks.
    expect(hookSkipped(["mcp", "--cli", "grok"], { CONVENO_ACP_WORKER: "1" })).toBe(false);
    expect(hookSkipped(["spawn", "grok"], { GROK_HOOK_EVENT: "x" })).toBe(false);
  });
});
