import { RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
let tui: RawClient;
beforeEach(async () => {
  h = await startHarness();
  tui = await h.authed("cli");
});
afterEach(async () => {
  await h.stop();
});

const permission = {
  id: "p1",
  kind: "permission" as const,
  text: "Run rm -rf build",
  tool: "Bash",
  options: [
    { id: "ok", label: "Allow once", effect: "allow_once" as const },
    { id: "no", label: "Deny", effect: "deny" as const },
  ],
  answerable: "here" as const,
};

interface Team {
  starterC: RawClient;
  starter: { id: string; name: string };
  helperC: RawClient;
  helper: { id: string; name: string };
}

/** A session whose window can show question boxes, and a helper it started. */
async function team(opts: { forms?: boolean } = {}): Promise<Team> {
  const starterC = await h.authed("mcp");
  const starter = (
    await register(starterC, { name: "main", hostPid: 70, forms: opts.forms ?? true })
  ).session;
  const helperC = await h.authed("adapter");
  const helper = (
    await register(helperC, {
      name: "w1",
      cli: "codex",
      spawned: true,
      acp: true,
      startedBy: starter.id,
    })
  ).session;
  return { starterC, starter, helperC, helper };
}

const notes = async (c: RawClient, id: string) =>
  (await c.call("message.inbox", { sessionId: id, unreadOnly: false })).messages
    .filter((m) => bodyOf(m).event === "needs.you")
    .map((m) => String(bodyOf(m).detail));

const needOf = async (helper: string) =>
  (await tui.call("session.list", {})).sessions.find((s) => s.id === helper)?.needsYou?.[0];

describe("helper needs in the starter's window", () => {
  it("routes a need to a starter that can show boxes, and the note asks for show_need", async () => {
    const t = await team();
    const { need } = await t.helperC.call("needs.set", {
      sessionId: t.helper.id,
      need: permission,
    });
    expect(need.askIn).toBe(t.starter.id);
    expect((await needOf(t.helper.id))?.askIn).toBe(t.starter.id);
    const got = await notes(t.starterC, t.starter.id);
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("(w1) is waiting for the user: Bash: Run rm -rf build.");
    expect(got[0]).toContain("Call show_need now");
    expect(got[0]).toContain("Don't answer it yourself.");
  });

  it("tells the starter once when its window can't show boxes", async () => {
    const t = await team({ forms: false });
    const { need } = await t.helperC.call("needs.set", {
      sessionId: t.helper.id,
      need: permission,
    });
    expect(need.askIn).toBeUndefined();
    const got = await notes(t.starterC, t.starter.id);
    expect(got).toEqual([
      "Codex (w1) is waiting for the user: Bash: Run rm -rf build. Only the user can answer it, on Conveno's screen. Don't answer it yourself.",
    ]);
  });

  it("keeps a window's need in its window: nobody who messaged it hears of it", async () => {
    const t = await team({ forms: false });
    const winC = await h.authed("adapter");
    const win = (await register(winC, { name: "win", cli: "claude", hostPid: 88 })).session;
    await t.starterC.call("message.send", {
      sessionId: t.starter.id,
      to: win.id,
      kind: "text",
      body: { text: "do the thing" },
    });
    const { need } = await winC.call("needs.set", { sessionId: win.id, need: permission });
    expect(need.askIn).toBeUndefined();
    expect(await notes(t.starterC, t.starter.id)).toEqual([]);
    expect((await needOf(win.id))?.id).toBe("p1");
  });

  it("keeps the need of a window spawn_session opened in that window", async () => {
    const t = await team();
    const winC = await h.authed("adapter");
    const win = (
      await register(winC, {
        name: "w-window",
        cli: "claude",
        hostPid: 89,
        spawned: true,
        startedBy: t.starter.id,
      })
    ).session;
    const { need } = await winC.call("needs.set", { sessionId: win.id, need: permission });
    expect(need.askIn).toBeUndefined();
    expect(await notes(t.starterC, t.starter.id)).toEqual([]);
  });

  it("asks only the starter, never a session that messaged the helper", async () => {
    const t = await team();
    const otherC = await h.authed("mcp");
    const other = (await register(otherC, { name: "peer", hostPid: 71, forms: true })).session;
    await otherC.call("message.send", {
      sessionId: other.id,
      to: t.helper.id,
      kind: "text",
      body: { text: "please look" },
    });
    const a = await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    expect(a.need.askIn).toBe(t.starter.id);
    expect(await notes(otherC, other.id)).toEqual([]);
    // The heartbeat says the starter's window can no longer show boxes: nobody else is asked.
    await t.starterC.call("session.heartbeat", { sessionId: t.starter.id, forms: false });
    const b = await t.helperC.call("needs.set", {
      sessionId: t.helper.id,
      need: { ...permission, id: "p2" },
    });
    expect(b.need.askIn).toBeUndefined();
    expect(await notes(otherC, other.id)).toEqual([]);
  });

  it("asks nobody when the starter's window closed", async () => {
    const t = await team();
    // Busy, so the closed starter does not stop it yet.
    await t.helperC.call("turn.start", { sessionId: t.helper.id });
    await t.starterC.call("session.unregister", { sessionId: t.starter.id });
    const { need } = await t.helperC.call("needs.set", {
      sessionId: t.helper.id,
      need: permission,
    });
    expect(need.askIn).toBeUndefined();
    expect(await notes(tui, t.starter.id)).toEqual([]);
    expect((await needOf(t.helper.id))?.id).toBe("p1");
  });

  it("an unrelated session's question never reaches the starter's window", async () => {
    const t = await team();
    const strangerC = await h.authed("adapter");
    const stranger = (await register(strangerC, { name: "larynth", cli: "claude", hostPid: 90 }))
      .session;
    // It was once messaged by the starter's helper, which is not a task from anyone.
    await t.helperC.call("message.send", {
      sessionId: t.helper.id,
      to: stranger.id,
      kind: "text",
      body: { text: "fyi" },
      wake: false,
    });
    const { need } = await strangerC.call("needs.set", {
      sessionId: stranger.id,
      need: permission,
    });
    expect(need.askIn).toBeUndefined();
    expect(await notes(t.starterC, t.starter.id)).toHaveLength(0);
    expect((await needOf(stranger.id))?.id).toBe("p1");
  });

  it("a helper's need goes to the session that started it, not to another starter", async () => {
    const t = await team();
    const mainC = await h.authed("mcp");
    const main = (await register(mainC, { name: "spawner", hostPid: 72, forms: true })).session;
    const hc = await h.authed("adapter");
    const helper = (
      await register(hc, { name: "w2", cli: "codex", spawned: true, acp: true, startedBy: main.id })
    ).session;
    const { need } = await hc.call("needs.set", { sessionId: helper.id, need: permission });
    expect(need.askIn).toBe(main.id);
    expect(await notes(t.starterC, t.starter.id)).toHaveLength(0);
  });

  it("presents one need at a time and takes its answer once, from that connection only", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    await t.helperC.call("events.subscribe", { sessionId: t.helper.id });
    const tui2 = await h.authed("mcp");
    // Only an MCP connection presents.
    expect((await tui.rpc("needs.present", { sessionId: t.starter.id })).error?.code).toBe(
      RpcErrorCode.Unauthorized,
    );
    const first = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    expect(first.presentation?.from).toMatchObject({ sessionId: t.helper.id, name: "w1" });
    expect(first.presentation?.need.id).toBe("p1");
    // Already shown: a second ask gets nothing new.
    expect(
      (await tui2.call("needs.present", { sessionId: t.starter.id })).presentation,
    ).toBeUndefined();

    const answer = {
      sessionId: t.helper.id,
      id: "p1",
      answer: { optionId: "no" },
      via: "box",
      presentationId: first.presentation?.id,
    };
    // Another connection, a made-up id, the tui route: all refused.
    expect((await tui2.rpc("needs.answer", answer)).error?.code).toBe(RpcErrorCode.NotFound);
    expect(
      (await t.starterC.rpc("needs.answer", { ...answer, presentationId: "x".repeat(24) })).error
        ?.code,
    ).toBe(RpcErrorCode.NotFound);
    expect((await t.starterC.rpc("needs.answer", { ...answer, via: "tui" })).error?.code).toBe(
      RpcErrorCode.Unauthorized,
    );
    expect((await tui.rpc("needs.answer", { ...answer })).error?.code).toBe(
      RpcErrorCode.Unauthorized,
    );
    expect(await t.starterC.call("needs.answer", answer)).toEqual({ ok: true });
    expect((await t.starterC.rpc("needs.answer", answer)).error?.code).toBe(RpcErrorCode.NotFound);
    expect(
      await t.helperC.call("needs.wait", { sessionId: t.helper.id, id: "p1", timeoutMs: 1 }),
    ).toMatchObject({ outcome: "answered", answer: { optionId: "no" } });
    await expect
      .poll(() => t.helperC.events.find((e) => e.event === "needs.answered"))
      .toMatchObject({ data: { via: "box", answeredIn: t.starter.id } });
  });

  it("refuses a presentation for a need answered on Conveno's screen first", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const { presentation } = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    await tui.call("needs.answer", {
      sessionId: t.helper.id,
      id: "p1",
      answer: { optionId: "ok" },
      via: "tui",
    });
    const r = await t.starterC.rpc("needs.answer", {
      sessionId: t.helper.id,
      id: "p1",
      answer: { optionId: "no" },
      via: "box",
      presentationId: presentation?.id,
    });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect(
      await t.helperC.call("needs.wait", { sessionId: t.helper.id, id: "p1", timeoutMs: 1 }),
    ).toMatchObject({ answer: { optionId: "ok" } });
  });

  it("lets the need be shown again after a release or a closed connection", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const a = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    expect(
      await t.starterC.call("needs.release", {
        sessionId: t.starter.id,
        presentationId: a.presentation?.id,
      }),
    ).toEqual({ released: true });
    expect(
      await t.starterC.call("needs.release", {
        sessionId: t.starter.id,
        presentationId: a.presentation?.id,
      }),
    ).toEqual({ released: false });
    // Still open for the person on Conveno's screen.
    expect((await needOf(t.helper.id))?.id).toBe("p1");
    const other = await h.authed("mcp");
    const b = await other.call("needs.present", { sessionId: t.starter.id });
    expect(b.presentation?.need.id).toBe("p1");
    other.close();
    await expect
      .poll(
        async () =>
          (await t.starterC.call("needs.present", { sessionId: t.starter.id })).presentation,
      )
      .toBeDefined();
  });

  it("never shows a box for a need answered only in its own window, and lists it", async () => {
    const t = await team();
    await t.helperC.call("needs.set", {
      sessionId: t.helper.id,
      need: { id: "q1", kind: "question", text: "Which db?", answerable: "in-window" },
    });
    expect((await notes(t.starterC, t.starter.id))[0]).toContain(
      "is asking the user in its own window: Which db? The user answers there.",
    );
    const r = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    expect(r.presentation).toBeUndefined();
    expect(r.inWindow).toEqual([{ sessionId: t.helper.id, name: "w1", cli: "codex" }]);
  });

  it("does not route a starter's own need to itself", async () => {
    const t = await team();
    const { need } = await t.starterC.call("needs.set", {
      sessionId: t.starter.id,
      need: permission,
    });
    expect(need.askIn).toBeUndefined();
  });

  it("never routes a starter's own need to a helper that sent it something", async () => {
    const t = await team();
    await t.helperC.call("session.heartbeat", { sessionId: t.helper.id, forms: true });
    await t.helperC.call("message.send", {
      sessionId: t.helper.id,
      to: t.starter.id,
      kind: "text",
      body: { text: "done" },
      wake: false,
    });
    await t.starterC.call("message.send", {
      sessionId: t.starter.id,
      to: t.helper.id,
      kind: "text",
      body: { text: "task" },
      wake: false,
    });
    const { need } = await t.starterC.call("needs.set", {
      sessionId: t.starter.id,
      need: permission,
    });
    expect(need.askIn).toBeUndefined();
    expect(await notes(t.helperC, t.helper.id)).toEqual([]);
  });

  it("keeps Claude's 'needs your input' for Conveno's own question box off the list", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const elicitation = {
      id: "cc-elicitation",
      kind: "question" as const,
      text: "Claude Code needs your input",
      answerable: "in-window" as const,
    };
    // No box open: it is a real need of the starter.
    await t.starterC.call("needs.set", { sessionId: t.starter.id, need: elicitation });
    expect(
      (await tui.call("session.list", {})).sessions.find((s) => s.id === t.starter.id)?.needsYou,
    ).toHaveLength(1);
    await t.starterC.call("needs.clear", { sessionId: t.starter.id });
    // The box is open: the same notification is not a need.
    await t.starterC.call("needs.present", { sessionId: t.starter.id });
    await t.starterC.call("needs.set", { sessionId: t.starter.id, need: elicitation });
    const starter = (await tui.call("session.list", {})).sessions.find(
      (s) => s.id === t.starter.id,
    );
    expect(starter?.needsYou ?? []).toEqual([]);
    expect(await notes(t.helperC, t.helper.id)).toEqual([]);
  });

  it("keeps Codex's 'waiting for your permission' for Conveno's own question box off the list", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const waiting = {
      id: "codex-approval",
      kind: "permission" as const,
      text: "Codex is waiting for your permission.",
      allowText: false,
      answerable: "in-window" as const,
    };
    // No box open: a real approval, shown.
    await t.starterC.call("needs.set", { sessionId: t.starter.id, need: waiting });
    expect(
      (await tui.call("session.list", {})).sessions.find((s) => s.id === t.starter.id)?.needsYou,
    ).toHaveLength(1);
    await t.starterC.call("needs.clear", { sessionId: t.starter.id });
    // The box is open: the same wait is the box.
    await t.starterC.call("needs.present", { sessionId: t.starter.id });
    await t.starterC.call("needs.set", { sessionId: t.starter.id, need: waiting });
    const starter = (await tui.call("session.list", {})).sessions.find(
      (s) => s.id === t.starter.id,
    );
    expect(starter?.needsYou ?? []).toEqual([]);
    expect(await notes(t.helperC, t.helper.id)).toEqual([]);
  });

  it("says a box was lost, not answered, when Conveno restarted while it was open", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const { presentation } = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    expect(presentation).toBeDefined();
    await h.restart();
    const c = await h.authed("mcp");
    const r = await c.rpc("needs.answer", {
      sessionId: t.helper.id,
      id: "p1",
      answer: { optionId: "ok" },
      via: "box",
      presentationId: presentation?.id,
    });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect(r.error?.data).toEqual({ reason: "box_lost" });
  });

  it("shows the next need when the oldest one's session row is gone", async () => {
    const t = await team();
    await t.helperC.call("needs.set", { sessionId: t.helper.id, need: permission });
    const otherC = await h.authed("adapter");
    const other = (
      await register(otherC, {
        name: "w2",
        cli: "codex",
        spawned: true,
        acp: true,
        startedBy: t.starter.id,
      })
    ).session;
    h.clock.ms += 1_000;
    await otherC.call("needs.set", { sessionId: other.id, need: { ...permission, id: "p2" } });
    // The first helper's row goes while its need is still held in memory.
    const { DatabaseSync } = await import("node:sqlite");
    const { join } = await import("node:path");
    const db = new DatabaseSync(join(h.dir, "conveno.db"));
    db.prepare("DELETE FROM sessions WHERE id = ?").run(t.helper.id);
    db.close();
    const { presentation } = await t.starterC.call("needs.present", { sessionId: t.starter.id });
    expect(presentation?.from.sessionId).toBe(other.id);
    expect(presentation?.need.id).toBe("p2");
  });
});
