import { type EventPayload, OWNER_SESSION_ID, type Session } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import {
  ACTIVITY_MAX,
  appendActivity,
  createActivityTracker,
  firstLine,
  WAKE_MS,
} from "./activity.js";
import { sessionLabel, shortName, toolName } from "./names.js";
import { session } from "./test-helpers.js";

const claude = session(1, { name: "main", cli: "claude", status: "idle" });
const codex = session(2, { name: "api-fix", cli: "codex", status: "idle" });
const grok = session(3, { name: "docs", cli: "grok", status: "idle" });

function text(from: Session, to: string, body: string, id = "m1"): EventPayload {
  return {
    event: "message.received",
    data: {
      message: {
        id: `01${id.padEnd(24, "0")}`,
        from: from.id,
        to,
        kind: "text",
        body: { text: body },
        urgent: false,
        createdAt: "2026-11-27T14:00:00.000Z",
        fromName: from.name,
        fromCli: from.cli,
      },
    },
  } as unknown as EventPayload;
}

const updated = (s: Session, change: "registered" | "updated" | "unregistered" | "offline") =>
  ({ event: "session.updated", data: { session: s, change } }) as unknown as EventPayload;

describe("names", () => {
  it("uses the tool's display name", () => {
    expect(toolName("claude")).toBe("Claude Code");
    expect(toolName("grok")).toBe("Grok Build");
    expect(toolName("antigravity")).toBe("Antigravity");
    expect(toolName("mystery")).toBe("mystery");
  });

  it("adds the short name only when two sessions share a tool", () => {
    const twin = session(4, { name: "tests", cli: "codex" });
    expect(sessionLabel(codex, [claude, codex])).toBe("Codex");
    expect(sessionLabel(codex, [claude, codex, twin])).toBe("Codex (api-fix)");
    expect(sessionLabel(twin, [claude, codex, twin])).toBe("Codex (tests)");
  });

  it("drops the computer from a remote name", () => {
    expect(shortName("laptop:api-fix")).toBe("api-fix");
    expect(shortName("api-fix")).toBe("api-fix");
  });
});

describe("firstLine", () => {
  it("takes the first line with words in it", () => {
    expect(firstLine("\n  run the tests in api/\nthen stop")).toBe("run the tests in api/");
    expect(firstLine("")).toBe("");
    // One plain line: control characters (an escape, a tab) become spaces.
    expect(firstLine("a\u001b[2Jb\tc  d")).toBe("a [2Jb c d");
  });

  it("cuts a very long line", () => {
    const line = firstLine("x".repeat(500));
    expect([...line]).toHaveLength(200);
    expect(line.endsWith("…")).toBe(true);
  });
});

describe("activity: messages", () => {
  it("logs A → B with the first line of the text", () => {
    const t = createActivityTracker();
    const r = t.handle(
      text(claude, codex.id, "run the tests in api/\nand tell me"),
      [claude, codex],
      1000,
    );
    expect(r.entries.map((e) => e.text)).toEqual(['Claude Code → Codex "run the tests in api/"']);
    expect(r.message).toMatchObject({ from: claude.id, to: codex.id, at: 1000 });
  });

  it("resolves a name, and lead", () => {
    const t = createActivityTracker();
    const lead = { ...claude, isOrchestrator: true } as Session;
    expect(t.handle(text(codex, "main", "hi"), [lead, codex], 1).message?.to).toBe(claude.id);
    expect(t.handle(text(codex, "lead", "hi"), [lead, codex], 2).message?.to).toBe(claude.id);
  });

  it("names two sessions of one tool apart", () => {
    const twin = session(4, { name: "tests", cli: "codex" });
    const r = createActivityTracker().handle(text(codex, twin.id, "go"), [claude, codex, twin], 1);
    expect(r.entries[0]?.text).toBe('Codex (api-fix) → Codex (tests) "go"');
  });

  it("says you for the owner and leaves the dot without a recipient session", () => {
    const r = createActivityTracker().handle(text(codex, "you", "done"), [codex], 1);
    expect(r.entries[0]?.text).toBe('Codex → you "done"');
    expect(r.message?.to).toBeUndefined();
  });

  it("falls back to the sender's tool when the sender is gone", () => {
    const r = createActivityTracker().handle(text(codex, claude.id, "bye"), [claude], 1);
    expect(r.entries[0]?.text).toBe('Codex → Claude Code "bye"');
  });

  it("does not log the daemon's own system messages", () => {
    const e = text(claude, codex.id, "x");
    if (e.event === "message.received") (e.data.message as { kind: string }).kind = "system";
    expect(createActivityTracker().handle(e, [claude, codex], 1).entries).toEqual([]);
  });
});

describe("activity: waking up", () => {
  it("logs woke up when an idle session starts working soon after a message", () => {
    const t = createActivityTracker();
    t.handle(text(claude, codex.id, "go"), [claude, codex], 1000);
    const r = t.handle(
      updated({ ...codex, status: "busy" } as Session, "updated"),
      [claude, codex],
      1000 + WAKE_MS,
    );
    expect(r.entries.map((e) => e.text)).toEqual(["Codex woke up"]);
  });

  it("does not when it took too long", () => {
    const t = createActivityTracker();
    t.handle(text(claude, codex.id, "go"), [claude, codex], 1000);
    const r = t.handle(
      updated({ ...codex, status: "busy" } as Session, "updated"),
      [claude, codex],
      1001 + WAKE_MS,
    );
    expect(r.entries).toEqual([]);
  });

  it("does not without a message, and only once per message", () => {
    const t = createActivityTracker();
    const busy = { ...codex, status: "busy" } as Session;
    expect(t.handle(updated(busy, "updated"), [claude, codex], 5).entries).toEqual([]);
    t.handle(text(claude, codex.id, "go"), [claude, codex], 10);
    expect(t.handle(updated(busy, "updated"), [claude, codex], 11).entries).toHaveLength(1);
    expect(
      t.handle(updated(busy, "updated"), [claude, { ...codex, status: "idle" } as Session], 12)
        .entries,
    ).toEqual([]);
  });

  it("does not log other status changes", () => {
    const t = createActivityTracker();
    const r = t.handle(
      updated({ ...codex, status: "waiting_on_question" } as Session, "updated"),
      [codex],
      1,
    );
    expect(r.entries).toEqual([]);
  });
});

describe("activity: joining, leaving and the lead", () => {
  it("logs joined, once", () => {
    const t = createActivityTracker();
    expect(t.handle(updated(grok, "registered"), [claude], 1).entries[0]?.text).toBe(
      "Grok Build joined",
    );
    expect(t.handle(updated(grok, "registered"), [claude, grok], 2).entries).toEqual([]);
  });

  it("logs left, for an unregister and for going offline", () => {
    const t = createActivityTracker();
    expect(t.handle(updated(codex, "unregistered"), [claude, codex], 1).entries[0]?.text).toBe(
      "Codex left",
    );
    expect(
      t.handle(updated({ ...codex, status: "offline" } as Session, "offline"), [claude, codex], 2)
        .entries[0]?.text,
    ).toBe("Codex left");
    expect(t.handle(updated(codex, "unregistered"), [claude], 3).entries).toEqual([]);
  });

  it("logs who is now in charge", () => {
    const t = createActivityTracker();
    const e = {
      event: "orchestrator.changed",
      data: { orchestrator: codex.id, previous: null },
    } as EventPayload;
    expect(t.handle(e, [claude, codex], 1).entries[0]?.text).toBe("Codex is now in charge");
    const none = {
      event: "orchestrator.changed",
      data: { orchestrator: null, previous: codex.id },
    } as EventPayload;
    expect(t.handle(none, [claude, codex], 2).entries).toEqual([]);
  });
});

describe("appendActivity", () => {
  it("keeps the last 50", () => {
    const entry = (id: number) => ({ id, at: id, text: `e${id}` });
    let list = [] as ReturnType<typeof entry>[];
    for (let i = 1; i <= 60; i++) list = appendActivity(list, [entry(i)]);
    expect(list).toHaveLength(ACTIVITY_MAX);
    expect(list[0]?.text).toBe("e11");
    expect(list[49]?.text).toBe("e60");
  });

  it("returns the same list when nothing is added", () => {
    const list = [{ id: 1, at: 1, text: "x" }];
    expect(appendActivity(list, [])).toBe(list);
  });
});

describe("activity: delivery", () => {
  const state = (s: string, from = claude.id, to = codex.id): EventPayload =>
    ({
      event: "message.state",
      data: { id: "01m1".padEnd(26, "0"), from, to, state: s },
    }) as unknown as EventPayload;

  it("says when a message is held, refused or not sure", () => {
    const t = createActivityTracker();
    const line = (s: string) => t.handle(state(s), [claude, codex], 1).entries.map((e) => e.text);
    expect(line("held")).toEqual(["Claude Code → Codex: Waiting until it's free"]);
    expect(line("refused")).toEqual(["Claude Code → Codex: Couldn't deliver"]);
    expect(line("unknown")).toEqual(["Claude Code → Codex: Not sure it arrived"]);
  });

  it("says delivered only after a message was held", () => {
    const t = createActivityTracker();
    expect(t.handle(state("delivered"), [claude, codex], 1).entries).toEqual([]);
    const heldLine = t.handle(state("held"), [claude, codex], 2).entries[0]?.id;
    const r = t.handle(state("delivered"), [claude, codex], 3);
    expect(r.entries.map((e) => e.text)).toEqual(["Claude Code → Codex: Delivered"]);
    // The held line was wrong after all: it goes.
    expect(r.retract).toEqual([heldLine]);
    expect(t.handle(state("delivered"), [claude, codex], 4).entries).toEqual([]);
  });

  it("says why a message is on hold", () => {
    const t = createActivityTracker();
    const ev = {
      event: "message.state",
      data: {
        id: "01m2".padEnd(26, "0"),
        from: claude.id,
        to: codex.id,
        state: "held",
        detail: "Codex has it queued",
      },
    } as unknown as EventPayload;
    expect(t.handle(ev, [claude, codex], 1).entries.map((e) => e.text)).toEqual([
      "Claude Code → Codex: On hold (Codex has it queued)",
    ]);
  });

  it("names the owner as you", () => {
    const t = createActivityTracker();
    const r = t.handle(state("held", OWNER_SESSION_ID), [codex], 1);
    expect(r.entries.map((e) => e.text)).toEqual(["you → Codex: Waiting until it's free"]);
  });
});

describe("activity: a wake the tool turned down", () => {
  const stateOf = (s: string): EventPayload =>
    ({
      event: "message.state",
      data: { id: "01m1".padEnd(26, "0"), from: claude.id, to: codex.id, state: s },
    }) as unknown as EventPayload;

  it.each([
    ["held", "Waiting until it's free"],
    ["refused", "Couldn't deliver"],
  ])("takes back woke up when the message turns out %s", (state, words) => {
    const t = createActivityTracker();
    t.handle(text(claude, codex.id, "go"), [claude, codex], 10);
    const woke = t.handle(
      updated({ ...codex, status: "busy" } as Session, "updated"),
      [claude, codex],
      11,
    );
    const wokeId = woke.entries[0]?.id;
    const r = t.handle(stateOf(state), [claude, codex], 12);
    expect(r.retract).toEqual([wokeId]);
    expect(r.entries.map((e) => e.text)).toEqual([`Claude Code → Codex: ${words}`]);
    // Said once: a second report does not take back woke up again (a second held line replaces
    // the first).
    const again = t.handle(stateOf(state), [claude, codex], 13).retract;
    expect(again).toEqual(state === "held" ? [r.entries[0]?.id] : undefined);
  });

  it("leaves woke up alone when the message was delivered", () => {
    const t = createActivityTracker();
    t.handle(text(claude, codex.id, "go"), [claude, codex], 10);
    t.handle(updated({ ...codex, status: "busy" } as Session, "updated"), [claude, codex], 11);
    expect(t.handle(stateOf("delivered"), [claude, codex], 12).retract).toBeUndefined();
  });
});
