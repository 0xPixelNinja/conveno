import { type AllowRule, isAllowed } from "@conveno/core";
import { describe, expect, it } from "vitest";
import { AllowListPolicy, answer, convenoToolOf, isRelayCommand } from "./permission.js";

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
  it("takes the server from rawInput when the agent names it (Antigravity 1.5.26)", () => {
    const mcp = (server: string, tool: string) => ({
      Arguments: {},
      ServerName: server,
      ToolName: tool,
    });
    const call = (server: string, tool: string, title = `MCP Tool ${tool}`) => ({
      title,
      kind: "execute",
      rawInput: mcp(server, tool),
    });
    expect(convenoToolOf(call("conveno", "whoami"))).toBe("whoami");
    expect(convenoToolOf(call("conveno", "send"))).toBe("send");
    expect(convenoToolOf(call("conveno", "send", "mcp_conveno_send"))).toBe("send");
    expect(convenoToolOf({ rawInput: mcp("conveno", "inbox") })).toBe("inbox");
    // Another server's tool with a Conveno tool's name.
    expect(convenoToolOf(call("other", "send"))).toBeUndefined();
    expect(convenoToolOf(call("conveno-extras", "inbox"))).toBeUndefined();
    expect(convenoToolOf(call("Conveno", "send"))).toBeUndefined();
    // rawInput decides over a title that names Conveno.
    expect(convenoToolOf(call("other", "send", "mcp_conveno_send"))).toBeUndefined();
    // Not a Conveno tool, or a title about another tool.
    expect(convenoToolOf(call("conveno", "evil"))).toBeUndefined();
    expect(convenoToolOf(call("conveno", "send", "MCP Tool whoami"))).toBeUndefined();
    expect(convenoToolOf(call("conveno", "send", "conveno send x; rm -rf /"))).toBeUndefined();
  });

  it("does not take an MCP Tool title alone for Conveno's", () => {
    expect(convenoToolOf({ title: "MCP Tool whoami", kind: "execute" })).toBeUndefined();
    expect(convenoToolOf({ title: "MCP Tool send" })).toBeUndefined();
    expect(convenoToolOf({ title: "mcp_conveno_send", kind: "execute" })).toBeUndefined();
  });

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
      convenoToolOf({ title: "conveno send main hi; rm -rf /", kind: "execute" }),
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

  it("allows Antigravity's MCP Tool calls only to Conveno's server", async () => {
    const mcpAsk = (server: string) => ({
      ...ask("MCP Tool send", "execute"),
      rawInput: { Arguments: { to: "main", text: "hi" }, ServerName: server, ToolName: "send" },
    });
    expect((await policy.decide(mcpAsk("conveno"), signal)).allowed).toBe(true);
    expect((await policy.decide(mcpAsk("other"), signal)).allowed).toBe(false);
    expect((await policy.decide(ask("MCP Tool send", "execute"), signal)).allowed).toBe(false);
  });

  it("still denies what the list does not cover", async () => {
    expect((await policy.decide(ask("rm -rf build", "execute"), signal)).allowed).toBe(false);
    expect((await policy.decide(ask("conveno_send", "execute"), signal)).allowed).toBe(false);
    expect((await policy.decide(ask("src/a.ts", "read"), signal)).allowed).toBe(true);
  });
});

describe("answer, denying", () => {
  const opt = (optionId: string, name: string, kind = "reject_once") => ({ optionId, name, kind });
  const allow = opt("allow", "Yes", "allow_once");
  const decline = opt("decline", "No, continue without running it");
  const cancel = opt("cancel", "No, and tell Codex what to do differently");

  it("picks the option that only refuses the call, whatever the order", () => {
    for (const options of [
      [allow, decline, cancel],
      [allow, cancel, decline],
    ]) {
      expect(answer({ toolCallId: "c", options }, false)).toEqual({
        outcome: "selected",
        optionId: "decline",
      });
    }
  });

  it("falls back to the first reject_once, then to cancelled", () => {
    const a = opt("a", "Reject");
    const b = opt("b", "Reject too");
    expect(answer({ toolCallId: "c", options: [allow, a, b] }, false)).toEqual({
      outcome: "selected",
      optionId: "a",
    });
    expect(answer({ toolCallId: "c", options: [allow, cancel] }, false)).toEqual({
      outcome: "selected",
      optionId: "cancel",
    });
    expect(answer({ toolCallId: "c", options: [allow] }, false)).toEqual({ outcome: "cancelled" });
  });
});

describe("the idle-wake relay command", () => {
  const policy = new AllowListPolicy(rules([{ kind: "read" }]));
  const signal = new AbortController().signal;

  it("is allowed as a Conveno tool", async () => {
    for (const title of [
      "C:\\Users\\x\\AppData\\Roaming\\npm\\conveno.cmd agy-relay",
      '& "C:/Users/x y/AppData/Roaming/npm/conveno.cmd" agy-relay',
      "Run `conveno agy-relay`",
      "conveno agy-relay",
      "/usr/local/bin/conveno agy-relay",
      "conveno.exe agy-relay",
      'node "C:/Users/x/conveno/bin.js" agy-relay',
    ]) {
      expect(isRelayCommand({ title, kind: "execute" }), title).toBe(true);
      expect((await policy.decide(ask(title, "execute"), signal)).allowed, title).toBe(true);
    }
  });

  it("is strict about what follows and what runs", async () => {
    for (const title of [
      "conveno agy-relay && rm x",
      "conveno agy-relayx",
      "conveno agy-relay; rm x",
      "conveno agy-relay | cat",
      "conveno agy-relay $(x)",
      "rm agy-relay",
      "evilconveno agy-relay",
      "node evil.js agy-relay",
    ]) {
      expect(isRelayCommand({ title, kind: "execute" }), title).toBe(false);
      expect((await policy.decide(ask(title, "execute"), signal)).allowed, title).toBe(false);
    }
    expect(isRelayCommand({ title: "conveno agy-relay", kind: "read" })).toBe(false);
  });
});
