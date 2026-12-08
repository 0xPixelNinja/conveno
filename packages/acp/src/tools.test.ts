import { type AllowRule, isAllowed } from "@conveno/core";
import { describe, expect, it } from "vitest";
import { AllowListPolicy, answer } from "./permission.js";
import { ToolTracker } from "./tools.js";

describe("ToolTracker", () => {
  it("remembers the title and kind of a call and names what the agent is doing", () => {
    const t = new ToolTracker();
    const doing = t.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run tests",
      kind: "execute",
    });
    expect(doing).toBe("Run tests");
    expect(
      t.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" }),
    ).toBe(undefined);
    expect(t.update({ sessionUpdate: "plan" })).toBeUndefined();
    expect(t.tools.get("c1")).toEqual({ title: "Run tests", kind: "execute" });
  });

  it("remembers the raw input of a call", () => {
    const t = new ToolTracker();
    const rawInput = { Arguments: {}, ServerName: "conveno", ToolName: "send" };
    t.update({ sessionUpdate: "tool_call", toolCallId: "c1", title: "MCP Tool send", rawInput });
    t.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    expect(t.tools.get("c1")).toEqual({ title: "MCP Tool send", rawInput });
  });

  it("keeps a bounded number of calls", () => {
    const t = new ToolTracker();
    for (let i = 0; i < 1100; i++) {
      t.update({ sessionUpdate: "tool_call", toolCallId: `c${i}`, title: "x" });
    }
    expect(t.tools.size).toBe(1000);
    expect(t.tools.has("c0")).toBe(false);
  });
});

const options = [
  { optionId: "yes", name: "Allow once", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
  { optionId: "no", name: "Reject", kind: "reject_once" },
];

const rules = (r: AllowRule[]) => (call: { kind?: string | null; title?: string | null }) =>
  isAllowed(r, call);

describe("AllowListPolicy", () => {
  const signal = new AbortController().signal;

  it("denies by default, with reject_once", async () => {
    const d = await new AllowListPolicy(rules([])).decide(
      { toolCallId: "1", kind: "execute", options },
      signal,
    );
    expect(d.allowed).toBe(false);
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "no" });
  });

  it("allows what a rule covers with allow_once, never allow_always", async () => {
    const policy = new AllowListPolicy(rules([{ kind: "execute", title: "npm test*" }]));
    const ok = await policy.decide(
      { toolCallId: "1", kind: "execute", title: "npm test --silent", options },
      signal,
    );
    expect(ok.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    const no = await policy.decide(
      { toolCallId: "2", kind: "execute", title: "rm -rf /", options },
      signal,
    );
    expect(no.allowed).toBe(false);
  });

  it("answers cancelled when the agent offers no matching option", () => {
    expect(answer({ toolCallId: "1", options: [] }, false)).toEqual({ outcome: "cancelled" });
  });
});
