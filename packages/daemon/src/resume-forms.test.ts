import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, register, startHarness } from "./test-utils.js";

const CWD = "/work/proj";
let h: Harness;
const state = { open: true as boolean | undefined };
beforeEach(async () => {
  state.open = true;
  h = await startHarness({ windowChecks: { codex: async () => state.open } });
});
afterEach(async () => {
  await h.stop();
});

const need = {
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

describe("a resumed lead window keeps its question boxes", () => {
  it("a Codex window starts no MCP server until its first Conveno call, so the resumed lead is still asked", async () => {
    const c = await h.authed("mcp");
    const lead = (
      await register(c, {
        name: "main",
        cli: "codex",
        cwd: CWD,
        pid: 4001,
        hostPid: 900,
        forms: true,
      })
    ).session;
    await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-x",
      sessionId: lead.id,
      turnStart: false,
    });
    await c.call("orchestrator.claim", { sessionId: lead.id });
    // The window was seen, then quit: the session goes offline.
    h.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    state.open = false;
    h.daemon.sweep();
    await expect.poll(async () => await statusOf(c, lead.id)).toBe("offline");
    // `codex resume`: its hook names the old thread; no MCP server runs yet, so nothing registers.
    state.open = true;
    const back = await c.call("session.bind", {
      cli: "codex",
      nativeId: "thread-x",
      hostPid: 901,
      cwd: CWD,
      turnStart: true,
    });
    expect(back.session?.id).toBe(lead.id);
    expect(await statusOf(c, lead.id)).not.toBe("offline");
    const helperC = await h.authed("adapter");
    const helper = (
      await register(helperC, {
        name: "w1",
        cli: "codex",
        spawned: true,
        acp: true,
        spawnedBy: lead.id,
      })
    ).session;
    const set = await helperC.call("needs.set", { sessionId: helper.id, need });
    expect(set.need.askIn).toBe(lead.id);
    const notes = (
      await c.call("message.inbox", { sessionId: lead.id, unreadOnly: false })
    ).messages
      .filter((m) => bodyOf(m).event === "needs.you")
      .map((m) => String(bodyOf(m).detail));
    expect(notes[0]).toContain("Call show_need now");
  });
});

const statusOf = async (c: Awaited<ReturnType<Harness["authed"]>>, id: string) =>
  (await c.call("session.list", { includeOffline: true })).sessions.find((s) => s.id === id)
    ?.status;
