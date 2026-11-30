import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AllowListPolicy, answer } from "./permission.js";
import { parseTurns, TURNS_MAX, TurnLog } from "./turns.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-turns-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("TurnLog", () => {
  it("joins streamed agent chunks into one entry and records tool calls", async () => {
    const path = join(dir, "t.jsonl");
    const log = new TurnLog(path);
    log.add("user", "do it");
    log.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } });
    log.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } });
    const doing = log.update({
      sessionUpdate: "tool_call",
      toolCallId: "c1",
      title: "Run tests",
      kind: "execute",
    });
    expect(doing).toBe("Run tests");
    log.update({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
    log.update({ sessionUpdate: "plan" });
    await log.settle();
    const entries = parseTurns(readFileSync(path, "utf8"));
    expect(entries.map((e) => [e.role, e.text])).toEqual([
      ["user", "do it"],
      ["assistant", "Hello"],
      ["tool", "Run tests (execute)"],
      ["tool", "Run tests: completed"],
    ]);
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(log.tools.get("c1")).toEqual({ title: "Run tests", kind: "execute" });
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("keeps a bounded ring buffer", () => {
    const log = new TurnLog(undefined);
    for (let i = 0; i < TURNS_MAX + 50; i++) log.add("user", `m${i}`);
    const recent = log.recent();
    expect(recent).toHaveLength(TURNS_MAX);
    expect(recent[0]?.text).toBe("m50");
  });

  it("skips lines that are not entries", () => {
    expect(
      parseTurns('{"seq":1,"role":"user","text":"a","at":"x"}\nnot json\n{"seq":2}\n'),
    ).toHaveLength(1);
  });
});

describe("permission answers", () => {
  const options = [
    { optionId: "a1", name: "Allow once", kind: "allow_once" },
    { optionId: "a2", name: "Always", kind: "allow_always" },
    { optionId: "r1", name: "Reject", kind: "reject_once" },
    { optionId: "r2", name: "Never", kind: "reject_always" },
  ];

  it("never picks an always option", () => {
    expect(answer({ toolCallId: "c", options }, true)).toEqual({
      outcome: "selected",
      optionId: "a1",
    });
    expect(answer({ toolCallId: "c", options }, false)).toEqual({
      outcome: "selected",
      optionId: "r1",
    });
    const onlyAlways = options.filter((o) => o.kind.endsWith("always"));
    expect(answer({ toolCallId: "c", options: onlyAlways }, true)).toEqual({
      outcome: "cancelled",
    });
    expect(answer({ toolCallId: "c", options: onlyAlways }, false)).toEqual({
      outcome: "cancelled",
    });
  });

  it("denies by default and allows what the rules cover", async () => {
    const signal = new AbortController().signal;
    const none = new AllowListPolicy([]);
    const d = await none.decide(
      { toolCallId: "c", kind: "edit", title: "Edit a.ts", options },
      signal,
    );
    expect(d).toMatchObject({ allowed: false, outcome: { optionId: "r1" } });
    expect(d.reason).toMatch(/nobody watches this worker/);
    const some = new AllowListPolicy([{ kind: "edit" }]);
    const e = await some.decide(
      { toolCallId: "c", kind: "edit", title: "Edit a.ts", options },
      signal,
    );
    expect(e).toMatchObject({ allowed: true, outcome: { optionId: "a1" } });
  });
});
