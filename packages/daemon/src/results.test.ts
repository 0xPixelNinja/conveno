import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

async function setup() {
  h = await startHarness();
  const c = await h.authed();
  const lead = (await register(c, { name: "main", cli: "claude" })).session;
  await c.call("orchestrator.claim", { sessionId: lead.id });
  const worker = (await register(c, { name: "agy", cli: "antigravity" })).session;
  return { c, lead, worker };
}

const send = (c: RawClient, from: string, to: string, text: string, extra = {}) =>
  c.call("message.send", { sessionId: from, to, kind: "text", body: { text }, ...extra });

let n = 0;
const wake = (c: RawClient, sessionId: string) =>
  c.call("turn.wake", { sessionId, listenerId: `listener-${++n}x` });

const inbox = async (c: RawClient, sessionId: string) =>
  (await c.call("message.inbox", { sessionId, unreadOnly: false })).messages;

const results = async (c: RawClient, sessionId: string) =>
  (await inbox(c, sessionId)).filter((m) => m.result !== undefined);

describe("task results", () => {
  it("posts the helper's final answer to the lead as a reply to the task, once", async () => {
    const { c, lead, worker } = await setup();
    const task = (await send(c, lead.id, "agy", "Build the login page")).message;
    expect((await wake(c, worker.id)).messages).toHaveLength(1);
    const end = {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Built it in src/login.tsx.",
      nativeTurnId: "t1",
    };
    await c.call("turn.end", end);
    // The same turn reported again (hook and observer): no second result.
    await c.call("turn.end", end);
    const got = await results(c, lead.id);
    expect(got).toHaveLength(1);
    expect(bodyOf(got[0]).text).toBe("Built it in src/login.tsx.");
    expect(got[0]?.replyTo).toBe(task.id);
    expect(got[0]?.from).toBe(worker.id);
    expect(got[0]?.result).toMatchObject({
      task: task.id,
      title: "Build the login page",
      outcome: "completed",
    });
    expect(got[0]?.quiet).toBeUndefined();
  });

  it("does not post for a turn that did not carry the task, nor without an outcome", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Build it");
    // The task is still queued: this turn did not carry it.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "something else",
    });
    expect(await results(c, lead.id)).toHaveLength(0);
    await wake(c, worker.id);
    // A call that only records the end (no outcome) posts nothing.
    await c.call("turn.end", { sessionId: worker.id, allowContinue: false });
    expect(await results(c, lead.id)).toHaveLength(0);
  });

  it("reports a turn the person typed after the task was answered, and says so", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Pick a color");
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Blue or green?",
    });
    // A wake-started turn with nothing new from the lead is not reported.
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "idle chatter",
    });
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Went with green.",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => bodyOf(m).text)).toEqual(["Went with green.", "Blue or green?"]);
    expect(got[1]?.result?.question).toBe(true);
    expect(got[0]?.result?.afterPerson).toBe(true);
  });

  it("reports a prompt the person typed while the task ran, which the CLI runs after the result", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Name a moon");
    await wake(c, worker.id);
    await c.call("turn.start", { sessionId: worker.id });
    // Typed while the task's turn runs: Claude Code fires its prompt hook now and holds the prompt.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Titan.",
      nativeTurnId: "p1",
    });
    // The held prompt runs as its own turn, with no prompt hook.
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Blue, as you asked.",
      nativeTurnId: "p2",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => bodyOf(m).text)).toEqual(["Blue, as you asked.", "Titan."]);
    expect(got[0]?.result?.afterPerson).toBe(true);
    // The task is done: the person's own chat after that stays in the window.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "private",
      nativeTurnId: "p3",
    });
    expect(await results(c, lead.id)).toHaveLength(2);
  });

  it("keeps the person's chat private when a prompt typed mid-task ran inside the task's turn", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Name a sea");
    await wake(c, worker.id);
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Coral Sea, and green.",
      nativeTurnId: "q1",
    });
    // No held turn followed: the person's next prompt is their own.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "private",
      nativeTurnId: "q2",
    });
    expect(await results(c, lead.id)).toHaveLength(1);
  });

  it("does not take a wake's turn after the result for a held prompt", async () => {
    const { c, lead, worker } = await setup();
    const other = (await register(c, { name: "peer", cli: "opencode" })).session;
    await send(c, lead.id, "agy", "Name a river");
    await wake(c, worker.id);
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Nile.",
      nativeTurnId: "r1",
    });
    await send(c, other.id, "agy", "fyi");
    expect((await wake(c, worker.id)).messages).toHaveLength(1);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Noted.",
      nativeTurnId: "r2",
    });
    expect(await results(c, lead.id)).toHaveLength(1);
  });

  it("says in the send result when no answer comes back by itself, and whether the window is busy", async () => {
    const { c, lead, worker } = await setup();
    const third = (await register(c, { name: "oc", cli: "opencode" })).session;
    // The lead's message is a task.
    const task = await send(c, lead.id, "agy", "Build it");
    expect(task.task).toBe(true);
    expect(task.noAnswer).toBeUndefined();
    expect(task.deliveredTo.busy).toBeUndefined();
    // A helper writing to another helper opens no task, and another session leads.
    const peer = await send(c, worker.id, third.name, "Look at this");
    expect(peer.task).toBeUndefined();
    expect(peer.noAnswer).toBe("other_lead");
    // To the lead, in a reply, or record only: nothing to warn about.
    expect((await send(c, worker.id, "lead", "Done")).noAnswer).toBeUndefined();
    expect((await send(c, worker.id, third.name, "fyi", { wake: false })).noAnswer).toBeUndefined();
    // A window in a turn says so.
    await c.call("turn.start", { sessionId: third.id });
    expect((await send(c, lead.id, third.name, "next")).deliveredTo.busy).toBe(true);
  });

  it("says no_lead when nobody leads", async () => {
    h = await startHarness();
    const c = await h.authed();
    const a = (await register(c, { name: "a", cli: "claude" })).session;
    const b = (await register(c, { name: "b", cli: "codex" })).session;
    const r = await send(c, a.id, b.name, "Do this");
    expect(r.task).toBeUndefined();
    expect(r.noAnswer).toBe("no_lead");
  });

  it("a woken turn that ended without any hook reports its tasks, so the person's next turn is not their answer", async () => {
    const { c, lead, worker } = await setup();
    const first = (await send(c, lead.id, "agy", "Write the essay")).message;
    await send(c, lead.id, "agy", "Say KIWI");
    // One wake hands over both. Grok runs no hook for it: the listener ends the turn when the host
    // says it was cancelled.
    expect((await wake(c, worker.id)).messages).toHaveLength(2);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "interrupted",
      finalText: "Rivers are",
      nativeTurnId: "w1",
    });
    let got = await results(c, lead.id);
    expect(got).toHaveLength(1);
    expect(got[0]?.result).toMatchObject({ outcome: "interrupted", task: first.id });
    expect(got[0]?.result?.alsoFor).toEqual(["Say KIWI"]);
    // The person types afterwards: their turn is marked as theirs and is not the answer of the tasks.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "DONE",
    });
    got = await results(c, lead.id);
    expect(got).toHaveLength(2);
    expect(bodyOf(got[0]).text).toBe("DONE");
    expect(got[0]?.result).toMatchObject({ outcome: "completed", afterPerson: true });
    expect(got[0]?.result?.alsoFor).toBeUndefined();
  });

  it("posts nothing for Conveno's own continuation turn, and still reports a later typed turn", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Say hi");
    // The first turn carries the task.
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Hi. Anything else?",
    });
    expect(await results(c, lead.id)).toHaveLength(1);
    // The Stop hook keeps the session busy for the relay ask, which ends with a short text.
    await c.call("turn.start", { sessionId: worker.id, continuation: true });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: ".",
    });
    expect(await results(c, lead.id)).toHaveLength(1);
    // A real person turn after it still reports.
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Later.",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => bodyOf(m).text)).toEqual(["Later.", "Hi. Anything else?"]);
    expect(got[0]?.result?.afterPerson).toBe(true);
  });

  it("still posts the result when the helper already messaged the lead, and says how many it sent", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Check the tests");
    await wake(c, worker.id);
    await send(c, worker.id, "main", "Running them now.");
    await send(c, worker.id, "main", "Half done.");
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "All green.",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => bodyOf(m).text)).toEqual(["All green."]);
    expect(got[0]?.result?.alsoSent).toBe(2);
  });

  it("keeps the person's chat in a helper's window private once its task came back done", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Say hi");
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Hi.",
    });
    // The lead reads it.
    await c.call("message.inbox", { sessionId: lead.id });
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Just chatting with the user.",
    });
    expect((await results(c, lead.id)).map((m) => bodyOf(m).text)).toEqual(["Hi."]);
    // Nothing new waits for the lead, so nothing wakes it.
    expect((await c.call("message.inbox", { sessionId: lead.id })).messages).toEqual([]);
    // A new task from the lead opens it again.
    await send(c, lead.id, "agy", "Say bye");
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Bye.",
    });
    expect((await results(c, lead.id)).map((m) => bodyOf(m).text)).toEqual(["Bye.", "Hi."]);
  });

  it("never posts a later turn's answer as the result of a task whose result found the lead's mailbox full", async () => {
    const { c, lead, worker } = await setup();
    const peer = (await register(c, { name: "peer", cli: "codex" })).session;
    await send(c, lead.id, "agy", "Say one");
    await wake(c, worker.id);
    // Fill the lead's mailbox: a send fails once it holds as many unread messages as it may.
    for (let i = 0; i < 1000; i++) {
      const full = await send(c, peer.id, "main", `note ${i}`, { wake: false }).then(
        () => false,
        () => true,
      );
      if (full) break;
    }
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "One.",
    });
    // The lead reads its mail.
    while ((await c.call("message.inbox", { sessionId: lead.id, limit: 100 })).unreadCount > 0);
    // A later turn, woken by a peer, is not the task's answer.
    await send(c, peer.id, "agy", "unrelated");
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Two.",
    });
    expect(await results(c, lead.id)).toEqual([]);
  });

  it("says how a failed or interrupted turn ended", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Refactor");
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      interrupted: true,
      outcome: "interrupted",
    });
    const got = await results(c, lead.id);
    expect(got[0]?.result).toMatchObject({ outcome: "interrupted", noText: true });
    expect(bodyOf(got[0]).text).toContain("interrupted");
  });

  it("opens no task for a record-only note, a message to the lead, or one from a peer", async () => {
    const { c, lead, worker } = await setup();
    const peer = (await register(c, { name: "peer", cli: "codex" })).session;
    await send(c, lead.id, "agy", "FYI only", { wake: false });
    await send(c, peer.id, "agy", "hello");
    await send(c, worker.id, "main", "question?");
    await c.call("turn.start", { sessionId: worker.id });
    await c.call("message.deliver", { sessionId: worker.id });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "ok",
    });
    expect(await results(c, lead.id)).toHaveLength(0);
    expect(await results(c, peer.id)).toHaveLength(0);
  });

  it("keeps the task's title when the lead replies, and a new task replaces it", async () => {
    const { c, lead, worker } = await setup();
    const first = (await send(c, lead.id, "agy", "Write the docs")).message;
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Which folder?",
    });
    await send(c, lead.id, "agy", "Use docs/", { replyTo: first.id });
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Done in docs/.",
    });
    const got = await results(c, lead.id);
    expect(got[0]?.result?.title).toBe("Write the docs");
  });

  it("returns the whole inbox newest first", async () => {
    const { c, lead, worker } = await setup();
    await send(c, worker.id, "main", "one");
    await send(c, worker.id, "main", "two");
    const texts = (await inbox(c, lead.id)).filter((m) => m.kind === "text");
    expect(texts.map((m) => bodyOf(m).text)).toEqual(["two", "one"]);
  });

  it("keeps a first task given as a prompt and sends its result to the spawner", async () => {
    const { c, lead } = await setup();
    const helper = (
      await register(c, {
        name: "h1",
        cli: "codex",
        spawnedBy: lead.id,
        firstTask: "Fix the build",
      })
    ).session;
    await c.call("turn.end", {
      sessionId: helper.id,
      allowContinue: true,
      outcome: "completed",
      finalText: "Fixed.",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => bodyOf(m).text)).toEqual(["Fixed."]);
    expect(got[0]?.result?.title).toBe("Fix the build");
  });

  it("sends the result of a first task with no spawner to the lead", async () => {
    const { c, lead } = await setup();
    const helper = (await register(c, { name: "h2", cli: "codex", firstTask: "Look around" }))
      .session;
    await c.call("turn.end", {
      sessionId: helper.id,
      allowContinue: true,
      outcome: "completed",
      finalText: "Seen it.",
    });
    expect((await results(c, lead.id)).map((m) => bodyOf(m).text)).toEqual(["Seen it."]);
  });

  it("answers the task that started the turn and names one handed over during it", async () => {
    const { c, lead, worker } = await setup();
    const a = (await send(c, lead.id, "agy", "Task A")).message;
    await wake(c, worker.id);
    await send(c, lead.id, "agy", "Task B");
    // A hook hands B over mid-turn, framed as the lead's task.
    const d = await c.call("message.deliver", { sessionId: worker.id });
    expect(d.orchestrator).toBe(lead.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Did A and B.",
    });
    const got = await results(c, lead.id);
    expect(got).toHaveLength(1);
    expect(got[0]?.replyTo).toBe(a.id);
    expect(got[0]?.result).toMatchObject({ title: "Task A", alsoFor: ["Task B"] });
  });

  it("sends a result for each task when the second waits for the next turn", async () => {
    const { c, lead, worker } = await setup();
    const a = (await send(c, lead.id, "agy", "Task A")).message;
    await wake(c, worker.id);
    const b = (await send(c, lead.id, "agy", "Task B")).message;
    // The end of A's turn hands B over to continue with.
    const end1 = await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: true,
      outcome: "completed",
      finalText: "A done.",
    });
    expect(end1.messages.map((m) => m.id)).toEqual([b.id]);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "B done.",
    });
    const got = await results(c, lead.id);
    expect(got.map((m) => [m.replyTo, bodyOf(m).text])).toEqual([
      [b.id, "B done."],
      [a.id, "A done."],
    ]);
  });

  it("does not count a task held behind the running turn as carried by it", async () => {
    const { c, lead, worker } = await setup();
    const a = (await send(c, lead.id, "agy", "Task A")).message;
    await wake(c, worker.id);
    const b = (await send(c, lead.id, "agy", "Task B")).message;
    await c.call("message.deliver", { sessionId: worker.id });
    await c.call("message.report", { sessionId: worker.id, ids: [b.id], state: "held" });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "A done.",
    });
    expect((await results(c, lead.id)).map((m) => m.replyTo)).toEqual([a.id]);
    await c.call("message.report", { sessionId: worker.id, ids: [b.id], state: "delivered" });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "B done.",
    });
    expect((await results(c, lead.id)).map((m) => m.replyTo)).toEqual([b.id, a.id]);
  });

  it("puts back a wake that never became a turn, and does not file the person's turn under it", async () => {
    const { c, lead, worker } = await setup();
    const a = (await send(c, lead.id, "agy", "Task A")).message;
    await wake(c, worker.id);
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "interrupted",
    });
    const b = (await send(c, lead.id, "agy", "Task B")).message;
    expect((await wake(c, worker.id)).messages.map((m) => m.id)).toEqual([b.id]);
    // The tool never starts the turn. Later the person types.
    if (h) h.clock.ms += 31_000;
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    const end = await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: true,
      outcome: "completed",
      finalText: "Answer to the person.",
    });
    // Only A's interrupted result: the person's turn did not carry B.
    const got = await results(c, lead.id);
    expect(got.map((m) => m.replyTo)).toEqual([a.id]);
    // B went back to queued, so the end of the person's turn hands it over again.
    expect(end.messages.map((m) => m.id)).toEqual([b.id]);
  });

  it("puts back a stalled wake when the tool says it is idle", async () => {
    const { c, lead, worker } = await setup();
    const b = (await send(c, lead.id, "agy", "Task B")).message;
    await wake(c, worker.id);
    if (h) h.clock.ms += 31_000;
    await c.call("turn.end", { sessionId: worker.id, allowContinue: false, idle: true });
    const st = await c.call("message.status", { sessionId: lead.id, ids: [b.id] });
    expect(st.statuses[0]?.state).toBe("stored");
  });
});

describe("results across a restart and with no lead", () => {
  it("keeps open tasks over a daemon restart, so the result still reaches the lead", async () => {
    h = await startHarness();
    let c = await h.authed();
    const lead = (await register(c, { name: "main", cli: "claude", hostPid: 50 })).session;
    await c.call("orchestrator.claim", { sessionId: lead.id });
    const worker = (await register(c, { name: "agy", cli: "antigravity", hostPid: 60 })).session;
    const task = (await send(c, lead.id, "agy", "Build the login page")).message;
    await wake(c, worker.id);
    await h.restart();
    c = await h.authed();
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Built it after the restart.",
      nativeTurnId: "t9",
    });
    const got = await results(c, lead.id);
    expect(got).toHaveLength(1);
    expect(bodyOf(got[0]).text).toBe("Built it after the restart.");
    expect(got[0]?.replyTo).toBe(task.id);
    // A second restart does not bring the answered task back as waiting.
    await h.restart();
    c = await h.authed();
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "Again.",
      nativeTurnId: "t10",
    });
    expect(await results(c, lead.id)).toHaveLength(1);
  });

  it("forgets a helper's tasks when the helper is removed", async () => {
    const { c, lead, worker } = await setup();
    await send(c, lead.id, "agy", "Task");
    await c.call("session.remove", { sessionId: worker.id });
    await h?.restart();
    const db = new DatabaseSync(join(h?.dir ?? "", "conveno.db"), { readOnly: true });
    expect(db.prepare("SELECT COUNT(*) AS n FROM open_tasks").get()).toEqual({ n: 0 });
    db.close();
  });

  it("counts a lead-change notice as unread that wakes no one", async () => {
    const { c, lead, worker } = await setup();
    await c.call("orchestrator.claim", { sessionId: worker.id });
    const old = (await c.call("session.list", {})).sessions.find((s) => s.id === lead.id);
    // The role notices (granted, then revoked) are unread, and none of them wakes the session.
    expect(old?.unreadCount).toBeGreaterThan(0);
    expect(old?.unreadQuiet).toBe(old?.unreadCount);
  });

  it("keeps a result for the person when nobody leads, as an unread result on the helper only", async () => {
    h = await startHarness();
    const c = await h.authed();
    const worker = (
      await register(c, { name: "solo", cli: "claude", hostPid: 70, firstTask: "Fix the build" })
    ).session;
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    await c.call("turn.end", {
      sessionId: worker.id,
      allowContinue: false,
      outcome: "completed",
      finalText: "The build is fixed.",
      nativeTurnId: "p1",
    });
    const list = async () =>
      (await c.call("session.list", {})).sessions.find((s) => s.id === worker.id);
    expect((await list())?.unreadCount).toBe(1);
    expect((await list())?.unreadQuiet).toBe(1);
    // The helper's own agent never sees it.
    expect((await c.call("message.deliver", { sessionId: worker.id })).messages).toEqual([]);
    expect((await inbox(c, worker.id)).filter((m) => m.result !== undefined)).toHaveLength(0);
    expect((await list())?.unreadCount).toBe(1);
    // The person types in its window: they have seen it.
    await c.call("turn.start", { sessionId: worker.id, typed: true });
    expect((await list())?.unreadCount ?? 0).toBe(0);
  });
});

describe("results after a lead swap", () => {
  it("goes to the new lead for tasks the old lead gave a window and a helper, and moves needs", async () => {
    h = await startHarness();
    const c = await h.authed("mcp");
    const l1 = (await register(c, { name: "l1", hostPid: 981, forms: true })).session;
    const l2 = (await register(c, { name: "l2", hostPid: 982, forms: true })).session;
    await c.call("orchestrator.claim", { sessionId: l1.id });
    const win = (await register(c, { name: "win", cli: "claude", hostPid: 983 })).session;
    const helper = (
      await register(c, {
        name: "hlp",
        cli: "codex",
        hostPid: 984,
        spawned: true,
        spawnedBy: l1.id,
      })
    ).session;
    await send(c, l1.id, "win", "window task");
    await send(c, l1.id, "hlp", "helper task");
    await wake(c, win.id);
    await wake(c, helper.id);
    // The window waits on the person; the question was routed to the old lead's window.
    await c.call("needs.set", {
      sessionId: win.id,
      need: { id: "q1", kind: "question", text: "Which branch?", answerable: "here" },
    });
    const view = async (id: string) =>
      (await c.call("session.list", {})).sessions.find((s) => s.id === id);
    expect((await view(win.id))?.needsYou?.[0]?.askIn).toBe(l1.id);
    const ev = await h.authed();
    await ev.call("events.subscribe", { topics: ["orchestrator.changed"] });

    await c.call("orchestrator.claim", { sessionId: l2.id, via: "home" });

    expect((await view(win.id))?.needsYou?.[0]?.askIn).toBe(l2.id);
    expect((await inbox(c, l2.id)).map((m) => bodyOf(m).event)).toContain("needs.you");
    await ev.waitForEvents(1);
    expect(ev.events.at(-1)?.data).toMatchObject({ moved: { tasks: 2, needs: 1 } });

    for (const [w, t] of [
      [win, "window done"],
      [helper, "helper done"],
    ] as const) {
      await c.call("turn.end", {
        sessionId: w.id,
        allowContinue: false,
        outcome: "completed",
        finalText: t,
        nativeTurnId: `t-${w.name}`,
      });
    }
    expect((await results(c, l2.id)).map((m) => bodyOf(m).text).sort()).toEqual([
      "helper done",
      "window done",
    ]);
    expect(await results(c, l1.id)).toHaveLength(0);
  });
});
