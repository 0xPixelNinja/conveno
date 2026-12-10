import type { ConvenoClient } from "@conveno/core";
import { ConvenoError } from "@conveno/core";
import { type NeedsYou, newSessionId, RpcErrorCode } from "@conveno/protocol";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import {
  answerOf,
  lateAnswerNote,
  needForm,
  type ShowNeedDeps,
  showNeeds,
  staleBoxes,
} from "./show-need.js";

const starter = newSessionId();
const helper = { sessionId: newSessionId(), name: "w1", cli: "codex" as const };

const permission = (id: string, over: Partial<NeedsYou> = {}): NeedsYou => ({
  id,
  kind: "permission",
  text: "Run rm -rf build",
  tool: "Bash",
  options: [
    { id: "ok", label: "Allow once", effect: "allow_once" },
    { id: "always", label: "Always allow", effect: "allow_always" },
    { id: "no", label: "Deny", effect: "deny" },
  ],
  allowText: false,
  answerable: "here",
  since: "2026-12-08T09:00:00.000Z",
  ...over,
});

/** A daemon with a queue of needs to present, recording what the server sends it. */
function fakeDaemon(needs: NeedsYou[], opts: { inWindow?: boolean } = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const queue = [...needs];
  /** Resolve this to settle the current `needs.wait` as answered elsewhere. */
  let settle: ((outcome: "answered" | "cleared", reason?: string) => void) | undefined;
  let answerError: unknown;
  const client = {
    "needs.present": async (p: Record<string, unknown>) => {
      calls.push({ method: "needs.present", params: p });
      const need = queue.shift();
      return {
        ...(need
          ? { presentation: { id: `pres-${need.id}`.padEnd(20, "x"), from: helper, need } }
          : {}),
        inWindow: opts.inWindow ? [{ ...helper, name: "w2" }] : [],
      };
    },
    "needs.wait": (p: Record<string, unknown>) => {
      calls.push({ method: "needs.wait", params: p });
      return new Promise((resolve) => {
        settle = (outcome, reason) => resolve({ outcome, ...(reason ? { reason } : {}) });
      });
    },
    "needs.answer": async (p: Record<string, unknown>) => {
      calls.push({ method: "needs.answer", params: p });
      if (answerError) throw answerError;
      settle?.("answered");
      return { ok: true };
    },
    "needs.release": async (p: Record<string, unknown>) => {
      calls.push({ method: "needs.release", params: p });
      return { released: true };
    },
  } as unknown as ConvenoClient;
  return {
    client,
    calls,
    elsewhere: (o: "answered" | "cleared" = "answered", reason?: string) => settle?.(o, reason),
    failAnswers: (e: unknown) => {
      answerError = e;
    },
  };
}

/** Forms answered by a script; each entry answers one form, or waits for its abort. */
function forms(script: (ElicitResult | "wait" | "timeout")[]) {
  const seen: { message: string; timeout: number; aborted: () => boolean }[] = [];
  const elicit: ShowNeedDeps["elicit"] = (form, o) => {
    seen.push({ message: form.message, timeout: o.timeout, aborted: () => o.signal.aborted });
    const next = script.shift() ?? "wait";
    if (next === "timeout") {
      return Promise.reject(Object.assign(new Error("Request timed out"), { code: -32001 }));
    }
    if (next === "wait") {
      return new Promise((_r, reject) =>
        o.signal.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    }
    // Answers come after a person thinks about it, not at once.
    return new Promise((r) => setTimeout(() => r(next), 5));
  };
  return { elicit, seen };
}

/** A clock that moves one second on every read, so no box counts as refused at once. */
const slowClock = () => {
  let t = 1_000_000;
  return () => (t += 1_000);
};

describe("needForm", () => {
  it("asks for a required choice, never an empty form", () => {
    const f = needForm(helper, permission("p1"));
    expect(f.message).toBe("w1 (Codex) asks permission: Bash: Run rm -rf build");
    expect(f.requestedSchema.required).toEqual(["choice"]);
    expect(f.requestedSchema.properties.choice).toMatchObject({
      oneOf: [
        { const: "ok", title: "Allow once" },
        { const: "always", title: "Always allow" },
        { const: "no", title: "Deny" },
      ],
    });
    expect(JSON.stringify(f)).not.toContain("codex_approval_kind");
  });

  it("makes the choice optional when a typed reply is allowed, and sends the typed text", () => {
    const q = permission("q2", {
      kind: "question",
      text: "Which color?",
      options: [{ id: "o0", label: "Blue", effect: "other" }],
      allowText: true,
    });
    expect(needForm(helper, q).requestedSchema.required).toEqual([]);
    expect(answerOf(q, { reply: "Green" })).toEqual({ text: "Green" });
    expect(answerOf(q, { choice: "o0", reply: "Green" })).toEqual({
      optionId: "o0",
      text: "Green",
    });
    expect(answerOf(q, { choice: "o0" })).toEqual({ optionId: "o0" });
    expect(answerOf(q, {})).toBeUndefined();
  });

  it("adds a reply line for a question that takes typed text", () => {
    const q = permission("q1", {
      kind: "question",
      text: "Which db?",
      options: [],
      allowText: true,
    });
    const f = needForm(helper, q);
    expect(f.message.startsWith("w1 (Codex) asks you:")).toBe(true);
    expect(f.requestedSchema.required).toEqual(["reply"]);
    expect(answerOf(q, { reply: "  staging " })).toEqual({ text: "staging" });
    expect(answerOf(q, { reply: "  " })).toBeUndefined();
    expect(answerOf(permission("p1"), { choice: "nope" })).toBeUndefined();
  });
});

describe("showNeeds", () => {
  it("sends the person's pick as a box answer and tells the AI only the outcome", async () => {
    const d = fakeDaemon([permission("p1"), permission("p2")]);
    const f = forms([
      { action: "accept", content: { choice: "ok" } },
      { action: "accept", content: { choice: "no" } },
    ]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    const answers = d.calls.filter((c) => c.method === "needs.answer").map((c) => c.params);
    expect(answers).toEqual([
      {
        sessionId: helper.sessionId,
        id: "p1",
        answer: { optionId: "ok" },
        via: "box",
        presentationId: "pres-p1".padEnd(20, "x"),
      },
      expect.objectContaining({ id: "p2", answer: { optionId: "no" } }),
    ]);
    expect(run.text).toContain("The user allowed it once here for w1 (Codex).");
    expect(run.text).toContain("The user denied it here for w1 (Codex).");
    expect(run.shown).toBe(2);
  });

  it("never passes typed text back to the AI", async () => {
    const q = permission("q1", { kind: "question", text: "Which db?", allowText: true });
    const d = fakeDaemon([q]);
    const f = forms([{ action: "accept", content: { choice: "ok", reply: "the secret word" } }]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    expect(d.calls.find((c) => c.method === "needs.answer")?.params.answer).toEqual({
      optionId: "ok",
      text: "the secret word",
    });
    expect(run.text).not.toContain("secret");
  });

  it("treats Esc as not here: the need stays open, and no deny is sent", async () => {
    const d = fakeDaemon([permission("p1"), permission("p2")]);
    const f = forms([{ action: "cancel" }]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    expect(d.calls.some((c) => c.method === "needs.answer")).toBe(false);
    expect(d.calls.filter((c) => c.method === "needs.release")).toHaveLength(1);
    // It stops at the closed box and leaves the next need for later.
    expect(f.seen).toHaveLength(1);
    expect(run.text).toContain("The user closed the box for w1 (Codex).");
    expect(run.text).toContain("Don't call show_need again until a new note arrives.");
  });

  it("closes the box when the need is answered elsewhere first", async () => {
    const d = fakeDaemon([permission("p1")]);
    const f = forms(["wait"]);
    const done = showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    await expect.poll(() => d.calls.some((c) => c.method === "needs.wait")).toBe(true);
    d.elsewhere("answered");
    const run = await done;
    expect(f.seen[0]?.aborted()).toBe(true);
    expect(run.text).toContain("w1 (Codex) was answered in Conveno or in its own window.");
    // A host may keep the box up: the AI is told it does nothing.
    expect(run.text).toContain("If the user answers it, nothing changes: the first answer stands.");
    expect(run.stale.map((a) => a.name)).toEqual(["w1"]);
  });

  it("says the helper stopped waiting when its need is cleared", async () => {
    const d = fakeDaemon([permission("p1")]);
    const f = forms(["wait"]);
    const done = showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    await expect.poll(() => d.calls.some((c) => c.method === "needs.wait")).toBe(true);
    d.elsewhere("cleared");
    expect((await done).text).toContain("w1 (Codex) stopped waiting.");
  });

  it("says it was answered in the helper's own window, not that it stopped waiting", async () => {
    const d = fakeDaemon([permission("p1")]);
    const f = forms(["wait"]);
    const done = showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    await expect.poll(() => d.calls.some((c) => c.method === "needs.wait")).toBe(true);
    d.elsewhere("cleared", "answered_elsewhere");
    const text = (await done).text;
    expect(text).toContain("w1 (Codex) was answered in its own window.");
    expect(text).not.toContain("stopped waiting");
  });

  it("reports a lost race as answered elsewhere", async () => {
    const d = fakeDaemon([permission("p1")]);
    d.failAnswers(new ConvenoError(RpcErrorCode.NotFound, "closed"));
    const f = forms([{ action: "accept", content: { choice: "ok" } }]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    expect(run.text).toContain("was answered in Conveno or in its own window.");
  });

  it("says Conveno restarted when the daemon no longer knows the box, and asks to call again", async () => {
    const d = fakeDaemon([permission("p1"), permission("p2")]);
    d.failAnswers(new ConvenoError(RpcErrorCode.NotFound, "lost", "box_lost"));
    const f = forms([{ action: "accept", content: { choice: "ok" } }]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    expect(run.text).toContain("Conveno restarted while the box for");
    expect(run.text).toContain("call show_need again");
    expect(run.text).not.toContain("answered in Conveno or in its own window");
    expect(run.shown).toBe(1);
  });

  it("gives each box the need's time left, and a timeout says so", async () => {
    let t = Date.parse("2026-12-08T09:00:00.000Z");
    const d = fakeDaemon([permission("p1", { expiresAt: "2026-12-08T09:02:00.000Z" })]);
    const f = forms(["timeout"]);
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: () => t++ }, starter);
    expect(f.seen[0]?.timeout).toBeGreaterThan(119_000);
    expect(f.seen[0]?.timeout).toBeLessThanOrEqual(120_000);
    expect(run.text).toContain("got no answer here in time");
  });

  it("caps the boxes of one call", async () => {
    const d = fakeDaemon(Array.from({ length: 8 }, (_, i) => permission(`p${i}`)));
    const f = forms(
      Array.from({ length: 8 }, () => ({ action: "accept", content: { choice: "ok" } }) as const),
    );
    const run = await showNeeds({ client: d.client, elicit: f.elicit, now: slowClock() }, starter);
    expect(f.seen).toHaveLength(5);
    expect(run.shown).toBe(5);
  });

  it("counts a host that closes the box at once as a refusal", async () => {
    const d = fakeDaemon([permission("p1")]);
    const elicit: ShowNeedDeps["elicit"] = async () => ({ action: "decline" });
    const run = await showNeeds({ client: d.client, elicit, now: () => 5 }, starter);
    expect(run.refusedFast).toBe(1);
    expect(run.shown).toBe(0);
  });

  it("names helpers that ask in their own window, and says when nothing waits", async () => {
    const d = fakeDaemon([], { inWindow: true });
    const run = await showNeeds({ client: d.client, elicit: forms([]).elicit }, starter);
    expect(run.text).toContain("w2 (Codex) is asking in its own window. The user answers there.");
    const none = await showNeeds(
      { client: fakeDaemon([]).client, elicit: forms([]).elicit },
      starter,
    );
    expect(none.text).toBe("Nothing is waiting for the user here.");
  });
});

describe("staleBoxes", () => {
  const reply = (action: string) =>
    `Received a response for an unknown message ID: ${JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      result: { action, content: { choice: "ok" } },
    })}`;

  it("reports once when the user answers a box that was already answered elsewhere", () => {
    const s = staleBoxes();
    s.add([helper]);
    expect(s.late(reply("accept"))).toBe(true);
    const notes = s.take();
    expect(notes).toEqual([lateAnswerNote(["w1 (Codex)"])]);
    expect(notes[0]).toContain("the first answer stands");
    expect(s.take()).toEqual([]);
  });

  it("says nothing when the box was only closed, and ignores other errors and unknown replies", () => {
    const s = staleBoxes();
    s.add([helper]);
    expect(s.late("Connection closed")).toBe(false);
    expect(s.late(reply("cancel"))).toBe(true);
    expect(s.take()).toEqual([]);
    // No stale box is open any more: a stray reply is not attributed to anything.
    expect(s.late(reply("accept"))).toBe(false);
    expect(s.take()).toEqual([]);
  });

  it("forgets a box after its time", () => {
    let t = 0;
    const s = staleBoxes(() => t, 1_000);
    s.add([helper]);
    t = 2_000;
    expect(s.late(reply("accept"))).toBe(false);
  });
});
