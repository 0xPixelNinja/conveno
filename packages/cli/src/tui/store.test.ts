import type { Message } from "@conveno/protocol";
import { OWNER_SESSION_ID } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { testCtx } from "../test-utils.js";
import type { Store } from "./contract.js";
import { createStore, HISTORY_KEEP } from "./store.js";
import { fakeClient, ID, message, session, ticket } from "./test-helpers.js";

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
  it("reads sessions, the owner inbox and the tickets", async () => {
    const client = fakeClient({
      sessions: [session(1), session(2, { status: "offline" })],
      inbox: [message(1), message(2)],
      tickets: [ticket(1), ticket(2, { status: "answered", answer: "x" })],
    });
    const { store } = await make(client);
    const s = store.getState();
    expect(s.connection).toBe("ready");
    expect(s.sessions.map((x) => x.name)).toEqual(["worker-1", "worker-2"]);
    expect(s.inbox).toHaveLength(2);
    expect(s.tickets).toHaveLength(2);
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

describe("store: read state", () => {
  it("starts from the daemon's unread count and lowers it when messages are marked read", async () => {
    const { store, client } = await make(fakeClient({ inbox: [message(1), message(2)] }));
    expect(store.getState().unread).toBe(2);
    await store.actions.markRead([message(1).id, message(2).id]);
    expect(client.calls["owner.ack"]).toHaveBeenCalledWith({ ids: [message(1).id, message(2).id] });
    expect(store.getState().unread).toBe(0);
  });

  it("counts a new message as unread", async () => {
    const { store, client } = await make();
    client.emit({ event: "message.received", data: { message: message(3) } });
    expect(store.getState().unread).toBe(1);
  });
});

describe("store: events", () => {
  it("adds a message to the owner and to that session's history", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    client.emit({ event: "message.received", data: { message: message(3) } });
    const s = store.getState();
    expect(s.inbox.map((m) => m.id)).toEqual([message(3).id]);
    expect(s.history[ID(1)]).toHaveLength(1);
    // The same message again changes nothing.
    client.emit({ event: "message.received", data: { message: message(3) } });
    expect(store.getState().inbox).toHaveLength(1);
  });

  it("shows a message between two sessions in both of their chats", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1), session(2)] }));
    const byName = message(4, { to: session(2).name });
    const toLead = message(5, { to: "orchestrator" });
    client.emit({ event: "message.received", data: { message: byName } });
    const h = store.getState().history;
    expect(h[ID(1)]?.map((m) => m.id)).toEqual([byName.id]);
    expect(h[ID(2)]?.map((m) => m.id)).toEqual([byName.id]);
    // No lead: only the sender's chat.
    client.emit({ event: "message.received", data: { message: toLead } });
    expect(store.getState().history[ID(1)]).toHaveLength(2);
    expect(store.getState().history[ID(2)]).toHaveLength(1);
  });

  it("keeps only tickets the owner can answer, and updates them when answered", async () => {
    const { store, client } = await make();
    client.emit({ event: "ticket.created", data: { ticket: ticket(1) } });
    client.emit({
      event: "ticket.created",
      data: { ticket: ticket(2, { toSession: ID(7) as never }) },
    });
    client.emit({
      event: "ticket.created",
      data: { ticket: ticket(3, { kind: "permission", toSession: ID(7) as never }) },
    });
    expect(store.getState().tickets).toHaveLength(2);
    client.emit({
      event: "ticket.answered",
      data: { ticket: ticket(1, { status: "answered", answer: "main", answeredBy: "human" }) },
    });
    expect(store.getState().tickets.find((t) => t.id === ticket(1).id)?.status).toBe("answered");
  });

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
    client.emit({ event: "ticket.created", data: { ticket: ticket(1) } });
    off();
    client.emit({ event: "ticket.created", data: { ticket: ticket(2) } });
    expect(n).toBe(1);
  });
});

describe("store: actions", () => {
  it("sends as the owner and shows the message in the session's history", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    await store.actions.send("worker-1", "hi there");
    expect(client.calls["owner.send"]).toHaveBeenCalledWith({ to: "worker-1", text: "hi there" });
    expect(store.getState().history[ID(1)]?.at(-1)?.from).toBe(OWNER_SESSION_ID);
  });

  it("answers a question and a permission request", async () => {
    const client = fakeClient({ tickets: [ticket(1), ticket(2, { kind: "permission" })] });
    const { store } = await make(client);
    await store.actions.answerTicket(ticket(1).id, "main");
    await store.actions.decide(ticket(2).id, false);
    expect(client.calls["ticket.answer"]).toHaveBeenCalledWith({
      ticketId: ticket(1).id,
      response: "main",
    });
    expect(client.calls["ticket.answer"]).toHaveBeenCalledWith({
      ticketId: ticket(2).id,
      response: "deny",
    });
    expect(store.getState().tickets.every((t) => t.status === "answered")).toBe(true);
  });

  it("turns auto on", async () => {
    const client = fakeClient({ sessions: [session(1)] });
    const { store } = await make(client);
    await store.actions.setAuto(ID(1), true);
    expect(store.getState().sessions[0]?.auto).toBe(true);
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
    await waitFor(() => store.getState().connection === "daemon-down");
    await waitFor(() => store.getState().connection === "ready");
    expect(store.getState().sessions).toHaveLength(2);
    expect(first.closed).toBe(true);
    // Events from the new connection arrive.
    second.emit({ event: "ticket.created", data: { ticket: ticket(1) } });
    expect(store.getState().tickets).toHaveLength(1);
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

async function waitFor(cond: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("store: history", () => {
  // n messages between session 1 and the owner, oldest first.
  const chat = (n: number): Message[] =>
    Array.from({ length: n }, (_, i) =>
      message(0, {
        id: ID(1000 + i),
        createdAt: new Date(Date.UTC(2026, 10, 27, 12, 0, i)).toISOString(),
        body: { text: `m${i}` },
      }),
    );
  const texts = (ms: Message[] | undefined) =>
    (ms ?? []).map((m) => (m.body as { text: string }).text);

  it("loads the newest page, then older pages, until there is no more", async () => {
    const client = fakeClient({ sessions: [session(1)], history: chat(250) });
    const { store } = await make(client);
    await store.actions.loadHistory(ID(1));
    let s = store.getState();
    expect(s.history[ID(1)]).toHaveLength(100);
    expect(texts(s.history[ID(1)]).at(-1)).toBe("m249");
    expect(s.historyMore[ID(1)]).toBe(true);

    expect(await store.actions.loadOlder(ID(1))).toBe(true);
    s = store.getState();
    expect(s.history[ID(1)]).toHaveLength(200);
    expect(texts(s.history[ID(1)])[0]).toBe("m50");
    expect(s.historyMore[ID(1)]).toBe(true);

    expect(await store.actions.loadOlder(ID(1))).toBe(true);
    s = store.getState();
    expect(s.history[ID(1)]).toHaveLength(250);
    expect(s.historyMore[ID(1)]).toBe(false);
    expect(await store.actions.loadOlder(ID(1))).toBe(false);
    expect(texts(s.history[ID(1)])).toEqual(
      chat(250).map((m) => (m.body as { text: string }).text),
    );
  });

  it("merges live messages without duplicates and keeps the order", async () => {
    const all = chat(5);
    const client = fakeClient({ sessions: [session(1)], history: all });
    const { store } = await make(client);
    const live = all[4] as Message;
    client.emit({ event: "message.received", data: { message: live } });
    await store.actions.loadHistory(ID(1));
    expect(texts(store.getState().history[ID(1)])).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    // A live message again, after loading, changes nothing.
    client.emit({ event: "message.received", data: { message: live } });
    expect(store.getState().history[ID(1)]).toHaveLength(5);
    expect(store.getState().historyMore[ID(1)]).toBe(false);
  });

  it("holds at most HISTORY_KEEP messages and says there is more when it drops some", async () => {
    const all = chat(HISTORY_KEEP + 1);
    const client = fakeClient({ sessions: [session(1)], history: all.slice(0, HISTORY_KEEP) });
    const { store } = await make(client);
    for (let i = 0; i < 10; i++) await store.actions.loadOlder(ID(1));
    expect(store.getState().history[ID(1)]).toHaveLength(HISTORY_KEEP);
    client.emit({ event: "message.received", data: { message: all[HISTORY_KEEP] as Message } });
    const s = store.getState();
    expect(s.history[ID(1)]).toHaveLength(HISTORY_KEEP);
    expect(texts(s.history[ID(1)])[0]).toBe("m1");
    expect(s.historyMore[ID(1)]).toBe(true);
  });
});
