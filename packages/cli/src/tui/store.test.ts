import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RecentMessage } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCtx } from "../test-utils.js";
import type { Store } from "./contract.js";
import { billingUrl, createStore } from "./store.js";
import { fakeClient, ID, session } from "./test-helpers.js";

const stores: Store[] = [];
afterEach(async () => {
  for (const s of stores.splice(0)) await s.close();
});

async function make(client = fakeClient(), over: Parameters<typeof createStore>[1] = {}) {
  const ctx = await testCtx();
  const store = await createStore(ctx, {
    connect: async () => client,
    skipExtras: true,
    ...over,
  });
  stores.push(store);
  return { store, client, ctx };
}

describe("store: first load", () => {
  it("reads the sessions that are online", async () => {
    const client = fakeClient({
      sessions: [session(1), session(2, { status: "offline" }), session(3, { status: "busy" })],
    });
    const { store } = await make(client);
    const s = store.getState();
    expect(s.connection).toBe("ready");
    expect(s.sessions.map((x) => x.name)).toEqual(["helper-1", "helper-3"]);
    expect(client.calls["session.list"]).toHaveBeenCalledWith({ includeOffline: true });
  });

  it("subscribes to every event, without a session id", async () => {
    const { client } = await make();
    expect(client.calls["events.subscribe"]).toHaveBeenCalledWith({});
  });

  it("leaves relay and devices unset when the relay is off", async () => {
    const { store } = await make(fakeClient({ relay: false }));
    expect(store.getState().relay).toBeUndefined();
    expect(store.getState().devices).toBeUndefined();
  });
});

describe("store: recent messages", () => {
  const recent = (n: number, from: number, to: number, text: string): RecentMessage => ({
    id: `msg_${String(n).padStart(22, "0")}` as RecentMessage["id"],
    from: ID(from) as RecentMessage["from"],
    fromName: `helper-${from}`,
    fromCli: "claude" as const,
    to: ID(to) as RecentMessage["to"],
    toName: `helper-${to}`,
    toCli: "codex" as const,
    text,
    createdAt: `2026-11-27T12:0${n}:00.000Z`,
  });

  it("fills the activity with the messages from before the app opened, oldest first", async () => {
    const client = fakeClient({
      sessions: [session(1), session(2, { cli: "codex" })],
      recent: [
        recent(1, 1, 2, "run the tests"),
        recent(2, 2, 1, "3 fail\u001b[0m"),
        recent(3, 9, 2, "hi"),
      ],
    });
    const { store } = await make(client);
    expect(client.calls["message.recent"]).toHaveBeenCalledWith({ limit: 50 });
    const a = store.getState().activity;
    expect(a.map((e) => e.text)).toEqual([
      'Claude Code → Codex "run the tests"',
      'Codex → Claude Code "3 fail [0m"',
      // The sender is gone: its tool.
      'Claude Code → Codex "hi"',
    ]);
    expect(a[0]?.at).toBe(Date.parse("2026-11-27T12:01:00.000Z"));
    // Live messages go on after them.
    client.emit({
      event: "message.received",
      data: {
        message: {
          id: "msg_live",
          from: ID(1),
          to: ID(2),
          kind: "text",
          body: { text: "thanks" },
          urgent: false,
          createdAt: "2026-11-27T12:05:00.000Z",
        } as never,
      },
    });
    expect(store.getState().activity.at(-1)?.text).toBe('Claude Code → Codex "thanks"');
  });

  it("keeps going without them when the daemon has no message.recent", async () => {
    const client = fakeClient({ sessions: [session(1)] });
    client.calls["message.recent"] = vi.fn(async () => {
      throw new Error("Method not found");
    });
    const { store } = await make(client);
    expect(store.getState().connection).toBe("ready");
    expect(store.getState().activity).toEqual([]);
  });
});

describe("store: events", () => {
  it("follows sessions coming, changing and going", async () => {
    const { store, client } = await make();
    client.emit({ event: "session.updated", data: { session: session(1), change: "registered" } });
    client.emit({
      event: "session.updated",
      data: { session: session(1, { status: "busy" }), change: "updated" },
    });
    expect(store.getState().sessions).toHaveLength(1);
    expect(store.getState().sessions[0]?.status).toBe("busy");
    client.emit({
      event: "session.updated",
      data: { session: session(1), change: "unregistered" },
    });
    expect(store.getState().sessions).toHaveLength(0);
  });

  it("drops a session that goes offline", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1), session(2)] }));
    client.emit({
      event: "session.updated",
      data: { session: session(1, { status: "offline" }), change: "offline" },
    });
    expect(store.getState().sessions.map((s) => s.name)).toEqual(["helper-2"]);
  });

  it("moves the lead marker", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1), session(2)] }));
    client.emit({
      event: "orchestrator.changed",
      data: { orchestrator: ID(2) as never, previous: null },
    });
    expect(store.getState().sessions.map((s) => s.isOrchestrator)).toEqual([false, true]);
  });

  it("tells listeners about changes", async () => {
    const { store, client } = await make();
    let n = 0;
    const off = store.subscribe(() => n++);
    client.emit({ event: "session.updated", data: { session: session(1), change: "registered" } });
    off();
    client.emit({ event: "session.updated", data: { session: session(2), change: "registered" } });
    expect(n).toBe(1);
  });
});

describe("store: an away or closed lead", () => {
  const away = { awaySince: "2026-11-27T14:02:00.000Z" } as never;

  it("keeps an away row and a closed lead, and drops other closed rows", async () => {
    const { store } = await make(
      fakeClient({
        sessions: [
          session(1, { isOrchestrator: true, status: "offline" }),
          session(2, away),
          session(3, { status: "offline" }),
        ],
      }),
    );
    expect(store.getState().sessions.map((s) => s.name)).toEqual(["helper-1", "helper-2"]);
    expect(store.getState().sessions[1]?.awaySince).toBeDefined();
  });

  it("keeps the lead when its window closes, and drops any other closed row", async () => {
    const { store, client } = await make(
      fakeClient({ sessions: [session(1, { isOrchestrator: true }), session(2)] }),
    );
    client.emit({
      event: "session.updated",
      data: { session: session(1, { isOrchestrator: true, status: "offline" }), change: "offline" },
    });
    client.emit({
      event: "session.updated",
      data: { session: session(2, { status: "offline" }), change: "offline" },
    });
    expect(store.getState().sessions.map((s) => s.name)).toEqual(["helper-1"]);
    expect(store.getState().sessions[0]?.status).toBe("offline");
  });

  it("drops a closed row that stops being the lead", async () => {
    const { store, client } = await make(
      fakeClient({
        sessions: [session(1, { isOrchestrator: true, status: "offline" }), session(2)],
      }),
    );
    client.emit({
      event: "orchestrator.changed",
      data: { orchestrator: ID(2) as never, previous: ID(1) as never },
    });
    expect(store.getState().sessions.map((s) => s.name)).toEqual(["helper-2"]);
  });

  it("notes one swap, with what moved, and not a repeat of it", async () => {
    const { store, client } = await make(
      fakeClient({ sessions: [session(1, { isOrchestrator: true }), session(2, { name: "api" })] }),
    );
    const swap = {
      event: "orchestrator.changed",
      data: {
        orchestrator: ID(2) as never,
        previous: ID(1) as never,
        epoch: 4,
        moved: { messages: 2, helpers: 3, asks: 0, watches: 0, tasks: 1, needs: 2 },
      },
    } as const;
    client.emit(swap);
    client.emit(swap);
    expect(store.getState().swap).toEqual({
      n: 1,
      name: "api",
      helpers: 3,
      messages: 2,
      tasks: 1,
      needs: 2,
    });
  });

  it("says nothing for a first lead", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    client.emit({
      event: "orchestrator.changed",
      data: { orchestrator: ID(1) as never, previous: null, epoch: 1 },
    });
    expect(store.getState().swap).toBeUndefined();
  });

  it("notes a swap with no counts as nothing moved", async () => {
    const { store, client } = await make(
      fakeClient({ sessions: [session(1, { isOrchestrator: true }), session(2, { name: "api" })] }),
    );
    client.emit({
      event: "orchestrator.changed",
      data: { orchestrator: ID(2) as never, previous: ID(1) as never },
    });
    expect(store.getState().swap).toEqual({
      n: 1,
      name: "api",
      helpers: 0,
      messages: 0,
      tasks: 0,
      needs: 0,
    });
  });
});

describe("store: actions", () => {
  it("sends as the owner", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    await store.actions.send("helper-1", "hi there");
    expect(client.calls["owner.send"]).toHaveBeenCalledWith({ to: "helper-1", text: "hi there" });
  });

  it("makes a session the lead, and clears the lead", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1), session(2)] }));
    await store.actions.setLead(ID(2));
    expect(client.calls["orchestrator.claim"]).toHaveBeenCalledWith({
      sessionId: ID(2),
      via: "home",
    });
    expect(store.getState().sessions.map((s) => s.isOrchestrator)).toEqual([false, true]);
    await store.actions.clearLead();
    expect(store.getState().sessions.some((s) => s.isOrchestrator)).toBe(false);
  });

  it("renames a session", async () => {
    const { store } = await make(fakeClient({ sessions: [session(1)] }));
    await store.actions.rename(ID(1), "planner");
    expect(store.getState().sessions[0]?.name).toBe("planner");
  });

  it("removes a session through the daemon and from the list", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1), session(2)] }));
    await store.actions.remove(ID(2));
    expect(client.calls["session.remove"]).toHaveBeenCalledWith({ sessionId: ID(2) });
    expect(store.getState().sessions.map((s) => s.id)).toEqual([ID(1)]);
  });
});

describe("store: stop a helper", () => {
  const record = (dir: string, name: string, body: object) => {
    mkdirSync(join(dir, "spawn"), { recursive: true });
    writeFileSync(join(dir, "spawn", `${name}.json`), JSON.stringify(body));
  };

  it("says why a session that is not a helper cannot be stopped", async () => {
    const { store } = await make(fakeClient({ sessions: [session(1)] }));
    await expect(store.actions.stop(ID(1))).rejects.toThrow("Conveno didn't start that one");
    await expect(store.actions.stop(ID(9))).rejects.toThrow("gone already");
  });

  it("will not stop a helper that runs in a window", async () => {
    const { store, ctx } = await make(fakeClient({ sessions: [session(1)] }));
    record(ctx.dataDir, "helper-1", {
      name: "helper-1",
      cli: "claude",
      startedAt: "2026-11-27T12:00:00.000Z",
      sessionId: ID(1),
    });
    await expect(store.actions.stop(ID(1))).rejects.toThrow("runs in its own window");
  });
});

describe("store: the daemon goes away", () => {
  it("says so, then reconnects and loads again", async () => {
    const first = fakeClient({ sessions: [session(1)] });
    const second = fakeClient({ sessions: [session(1), session(2)] });
    let opens = 0;
    const { store } = await make(first, {
      watchMs: 20,
      backoffMs: [10],
      connect: async () => {
        opens++;
        if (opens === 1) return first;
        if (opens === 2) throw new Error("not yet");
        return second;
      },
    });
    first.calls["session.list"]?.mockRejectedValue(
      new Error("Connection to the Conveno daemon closed."),
    );
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.getState().connection));
    await vi
      .waitFor(() => expect(store.getState().connection).toBe("ready"), { timeout: 100 })
      .catch(() => undefined);
    await vi.waitFor(() => expect(seen).toContain("daemon-down"));
    await vi.waitFor(() => expect(store.getState().connection).toBe("ready"));
    expect(store.getState().sessions).toHaveLength(2);
    expect(first.closed).toBe(true);
    // Events from the new connection arrive.
    second.emit({ event: "session.updated", data: { session: session(3), change: "registered" } });
    expect(store.getState().sessions).toHaveLength(3);
  });

  it("says the service is stopped after an uninstall, and comes back once setup runs", async () => {
    const first = fakeClient({ sessions: [session(1)] });
    const second = fakeClient({ sessions: [session(1)] });
    let uninstalled = true;
    let opens = 0;
    const { store } = await make(first, {
      watchMs: 20,
      backoffMs: [10],
      connect: async () => {
        opens++;
        if (opens === 1) return first;
        if (uninstalled)
          throw Object.assign(new Error("stopped because Conveno was uninstalled"), {
            kind: "uninstalled",
          });
        return second;
      },
    });
    first.calls["session.list"]?.mockRejectedValue(
      new Error("Connection to the Conveno daemon closed."),
    );
    await vi.waitFor(() => expect(store.getState().connection).toBe("stopped"));
    await expect(store.actions.send("x", "y")).rejects.toThrow(/conveno setup/);
    uninstalled = false;
    await vi.waitFor(() => expect(store.getState().connection).toBe("ready"));
  });

  it("starts as daemon-down when the first connection fails", async () => {
    const { store } = await make(fakeClient(), {
      connect: async () => {
        throw new Error("no daemon");
      },
      backoffMs: [5_000],
    });
    expect(store.getState().connection).toBe("daemon-down");
    expect(store.getState().connectionDetail).toContain("no daemon");
    await expect(store.actions.send("x", "y")).rejects.toThrow(/not running/);
  });
});

describe("store: activity", () => {
  const msg = (from: string, to: string, body: string) =>
    ({
      event: "message.received",
      data: {
        message: {
          id: `01${"M".padEnd(24, "0")}`,
          from,
          to,
          kind: "text",
          body: { text: body },
          urgent: false,
          createdAt: "2026-11-27T14:00:00.000Z",
        },
      },
    }) as never;

  it("starts empty and logs joined and left", async () => {
    const { store, client } = await make();
    expect(store.getState().activity).toEqual([]);
    client.emit({
      event: "session.updated",
      data: { session: session(1, { cli: "codex" }), change: "registered" },
    });
    client.emit({
      event: "session.updated",
      data: { session: session(1, { cli: "codex" }), change: "unregistered" },
    });
    expect(store.getState().activity.map((a) => a.text)).toEqual(["Codex joined", "Codex left"]);
  });

  it("logs a message and keeps it as the latest, for the dot", async () => {
    const client = fakeClient({
      sessions: [session(1, { cli: "claude" }), session(2, { cli: "codex" })],
    });
    const { store } = await make(client);
    client.emit(msg(ID(1), ID(2), "run the tests\nplease"));
    const s = store.getState();
    expect(s.activity.map((a) => a.text)).toEqual(['Claude Code → Codex "run the tests"']);
    expect(s.lastMessage).toMatchObject({ from: ID(1), to: ID(2) });
  });

  it("logs a wake-up after a message, and who is in charge", async () => {
    const client = fakeClient({
      sessions: [session(1, { cli: "claude" }), session(2, { cli: "codex" })],
    });
    const { store } = await make(client);
    client.emit(msg(ID(1), ID(2), "go"));
    client.emit({
      event: "session.updated",
      data: { session: session(2, { cli: "codex", status: "busy" }), change: "updated" },
    });
    client.emit({
      event: "orchestrator.changed",
      data: { orchestrator: ID(2), previous: null },
    } as never);
    expect(store.getState().activity.map((a) => a.text)).toEqual([
      'Claude Code → Codex "go"',
      "Codex woke up",
      "Codex is now in charge",
    ]);
  });

  it("keeps only the last 50", async () => {
    const client = fakeClient({ sessions: [session(1), session(2, { cli: "codex" })] });
    const { store } = await make(client);
    for (let i = 0; i < 60; i++) client.emit(msg(ID(1), ID(2), `m${i}`));
    const list = store.getState().activity;
    expect(list).toHaveLength(50);
    expect(list[49]?.text).toContain("m59");
  });
});

describe("billingUrl", () => {
  it("opens production billing by default and the configured app otherwise", () => {
    expect(billingUrl({})).toBe("https://app.conveno.dev/billing");
    expect(billingUrl({ CONVENO_APP_URL: "http://localhost:5173/" })).toBe(
      "http://localhost:5173/billing",
    );
  });
});
