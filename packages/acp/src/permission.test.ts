import { type AllowRule, isAllowed } from "@conveno/core";
import { describe, expect, it } from "vitest";
import { AllowListPolicy, convenoToolOf } from "./permission.js";

const ask = (title: string, kind?: string) => ({
  toolCallId: "c1",
  title,
  ...(kind ? { kind } : {}),
  options: [
    { optionId: "yes", name: "Allow once", kind: "allow_once" },
    { optionId: "no", name: "Reject", kind: "reject_once" },
  ],
});

describe("convenoToolOf", () => {
  it("knows the forms agents give Conveno's tools", () => {
    for (const title of [
      "mcp_conveno_send",
      "mcp__conveno__send",
      "conveno_send",
      "conveno__send",
      "conveno/send",
      "conveno.send",
      "Tool: conveno/send",
      "mcp:conveno:send",
      "Conveno: send",
      "MCP_CONVENO_SEND",
      "Calling conveno/send",
      "RUN mcp_conveno_send",
    ]) {
      expect(convenoToolOf({ title }), title).toBe("send");
    }
    expect(convenoToolOf({ title: "Run mcp_conveno_whoami", kind: "other" })).toBe("whoami");
    expect(convenoToolOf({ title: "mcp_conveno_list_sessions", kind: "other" })).toBe(
      "list_sessions",
    );
    expect(convenoToolOf({ title: "mcp_conveno_spawn_session", kind: "fetch" })).toBe(
      "spawn_session",
    );
  });

  it("does not take a command, a file or another server's tool for one of Conveno's", () => {
    expect(
      convenoToolOf({ title: "conveno send boss hi; rm -rf /", kind: "execute" }),
    ).toBeUndefined();
    expect(convenoToolOf({ title: "conveno_send", kind: "execute" })).toBeUndefined();
    expect(convenoToolOf({ title: "conveno_send", kind: "edit" })).toBeUndefined();
    expect(convenoToolOf({ title: "mcp_other_send" })).toBeUndefined();
    expect(convenoToolOf({ title: "mcp_conveno_evil" })).toBeUndefined();
    expect(convenoToolOf({ title: "mcp_conveno-extras_send" })).toBeUndefined();
    expect(convenoToolOf({ title: "run mcp_conveno_send now" })).toBeUndefined();
    expect(convenoToolOf({ title: "Run mcp_conveno_whoami", kind: "execute" })).toBeUndefined();
    expect(convenoToolOf({ title: "rm -rf mcp_conveno_send" })).toBeUndefined();
    expect(convenoToolOf({ title: "Run mcp_conveno_send && rm x" })).toBeUndefined();
    expect(convenoToolOf({})).toBeUndefined();
  });
});

const rules = (r: AllowRule[]) => (call: { kind?: string | null; title?: string | null }) =>
  isAllowed(r, call);

describe("AllowListPolicy with Conveno's tools", () => {
  const policy = new AllowListPolicy(rules([{ kind: "read" }, { kind: "search" }]));
  const signal = new AbortController().signal;

  it("allows them even though the list does not cover them", async () => {
    const d = await policy.decide(ask("mcp_conveno_send", "other"), signal);
    expect(d.allowed).toBe(true);
    expect(d.outcome).toEqual({ outcome: "selected", optionId: "yes" });
    expect((await policy.decide(ask("mcp__conveno__inbox"), signal)).allowed).toBe(true);
  });

  it("still denies what the list does not cover", async () => {
    expect((await policy.decide(ask("rm -rf build", "execute"), signal)).allowed).toBe(false);
    expect((await policy.decide(ask("conveno_send", "execute"), signal)).allowed).toBe(false);
    expect((await policy.decide(ask("src/a.ts", "read"), signal)).allowed).toBe(true);
  });
});
