import { dataPaths, writeAccountTokens } from "@conveno/core";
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

describe("store: closed and away sessions", () => {
  const away = { awaySince: "2026-11-27T14:02:00.000Z" } as never;

  it("keeps an away row and drops every closed row", async () => {
    const { store } = await make(
      fakeClient({
        sessions: [session(1, { status: "offline" }), session(2, away), session(3)],
      }),
    );
    expect(store.getState().sessions.map((s) => s.name)).toEqual(["helper-2", "helper-3"]);
    expect(store.getState().sessions[0]?.awaySince).toBeDefined();
  });
});

describe("store: actions", () => {
  it("sends as the owner", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    await store.actions.send("helper-1", "hi there");
    expect(client.calls["owner.send"]).toHaveBeenCalledWith({ to: "helper-1", text: "hi there" });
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
  it("stops a helper through the daemon", async () => {
    const { store, client } = await make(
      fakeClient({ sessions: [session(1, { helper: true } as never)] }),
    );
    await store.actions.stop(ID(1));
    expect(client.calls["helper.stop"]).toHaveBeenCalledWith({ target: ID(1) });
  });

  it("says why a session that is not a helper cannot be stopped", async () => {
    const { store, client } = await make(fakeClient({ sessions: [session(1)] }));
    await expect(store.actions.stop(ID(1))).rejects.toThrow("runs in its own window");
    await expect(store.actions.stop(ID(9))).rejects.toThrow("gone already");
    expect(client.calls["helper.stop"]).toBeUndefined();
  });

  it("will not stop a session on another computer", async () => {
    const { store } = await make(
      fakeClient({ sessions: [session(1, { helper: true, remote: true } as never)] }),
    );
    await expect(store.actions.stop(ID(1))).rejects.toThrow("on another computer");
  });
});

describe("store: a helper's last answer", () => {
  it("reads it through the daemon", async () => {
    const answer = { text: "All done.", outcome: "completed", at: "2026-11-27T14:02:00.000Z" };
    const client = fakeClient({ sessions: [session(1, { helper: true } as never)] });
    const { store } = await make(client);
    client.calls["helper.lastAnswer"] = vi.fn(async () => ({ answer }));
    await expect(store.actions.lastAnswer(ID(1))).resolves.toEqual(answer);
    expect(client.calls["helper.lastAnswer"]).toHaveBeenCalledWith({ sessionId: ID(1) });
  });

  it("is undefined before the helper has answered", async () => {
    const { store } = await make(fakeClient({ sessions: [session(1, { helper: true } as never)] }));
    await expect(store.actions.lastAnswer(ID(1))).resolves.toBeUndefined();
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

  it("opens stopped, with Start offered, when Conveno is held stopped, and connects once it is started", async () => {
    const second = fakeClient({ sessions: [session(1)] });
    let held = true;
    const { store } = await make(fakeClient(), {
      backoffMs: [10],
      connect: async () => {
        if (held) throw Object.assign(new Error("Conveno is stopped."), { kind: "stopped" });
        return second;
      },
    });
    await vi.waitFor(() => expect(store.getState().connection).toBe("stopped"));
    expect(store.getState().service?.heldStopped).toBe(true);
    await expect(store.actions.send("x", "y")).rejects.toThrow(/Stop or start Conveno/);
    held = false;
    await vi.waitFor(() => expect(store.getState().connection).toBe("ready"));
    expect(store.getState().service?.heldStopped).toBeUndefined();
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

  it("logs a wake-up after a message", async () => {
    const client = fakeClient({
      sessions: [session(1, { cli: "claude" }), session(2, { cli: "codex" })],
    });
    const { store } = await make(client);
    client.emit(msg(ID(1), ID(2), "go"));
    client.emit({
      event: "session.updated",
      data: { session: session(2, { cli: "codex", status: "busy" }), change: "updated" },
    });
    expect(store.getState().activity.map((a) => a.text)).toEqual([
      'Claude Code → Codex "go"',
      "Codex woke up",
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
    expect(billingUrl({})).toBe("https://app.conveno.dev/billing?start=pro");
    expect(billingUrl({ CONVENO_APP_URL: "http://localhost:5173/" })).toBe(
      "http://localhost:5173/billing?start=pro",
    );
  });
});

describe("store: linking requests", () => {
  const request = (state: "new" | "checking" | "failed") => ({
    requestId: "r1",
    deviceId: "01KB0000000000000000000009" as never,
    name: "Dev-PC",
    since: "2026-12-12T10:00:00.000Z",
    state,
  });

  it("keeps the requests that the daemon announces, one for each new computer", async () => {
    const { store, client } = await make(fakeClient({ relay: true }));
    expect(store.getState().requests).toEqual([]);
    client.emit({ event: "devices.request", data: { request: request("new") } });
    client.emit({ event: "devices.request", data: { request: request("checking") } });
    expect(store.getState().requests.map((r) => r.state)).toEqual(["checking"]);
  });

  it("answers a request through the daemon and keeps what it says now", async () => {
    const { store, client } = await make(fakeClient({ relay: true }));
    client.emit({ event: "devices.request", data: { request: request("new") } });
    const r = await store.actions.answerRequest("r1", "check");
    expect(client.calls["devices.requestAnswer"]).toHaveBeenCalledWith({
      requestId: "r1",
      answer: "check",
    });
    expect(r.state).toBe("checking");
    expect(store.getState().requests.map((x) => x.state)).toEqual(["checking"]);
  });
});

describe("store: the account is checked with the server", () => {
  const status = {
    user: { id: "u", name: "Sam" },
    plan: "pro",
    status: "trialing",
    trialEnd: 4e9,
    trialDaysLeft: 9,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    paymentFailed: false,
  };

  let client = fakeClient({ relay: true });
  async function signedIn(answer: () => Response | Promise<Response>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer()),
    );
    client = fakeClient({ relay: true });
    const made = await make(client);
    await writeAccountTokens(dataPaths(made.ctx.platform, made.ctx.dataDir).account, {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 4e12,
    });
    await made.store.actions.refreshAccount();
    return made.store.getState().account;
  }
  afterEach(() => vi.unstubAllGlobals());

  it("shows the server's plan and trial", async () => {
    expect(await signedIn(() => Response.json(status))).toMatchObject({
      signedIn: true,
      checked: true,
      plan: "pro",
      trialDaysLeft: 9,
    });
  });

  it("tells the daemon to read the sign-in again when the account changed", async () => {
    await signedIn(() => Response.json(status));
    expect(client.calls["relay.recheck"]).toHaveBeenCalled();
  });

  it("tells the daemon about a new sign-in even when the plan looks the same as before", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(status)),
    );
    client = fakeClient({ relay: true });
    const made = await make(client);
    await writeAccountTokens(dataPaths(made.ctx.platform, made.ctx.dataDir).account, {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: 4e12,
    });
    await made.store.actions.refreshAccount();
    const before = client.calls["relay.recheck"]?.mock.calls.length ?? 0;
    await made.store.actions.refreshAccount({ signedIn: true });
    expect(client.calls["relay.recheck"]?.mock.calls.length).toBe(before + 1);
  });

  it("shows a revoked login as signed out", async () => {
    expect(await signedIn(() => new Response("no", { status: 401 }))).toEqual({
      signedIn: false,
      checked: true,
      expired: true,
    });
  });

  it("keeps the plan unknown when the server cannot be reached", async () => {
    const account = await signedIn(() => {
      throw new TypeError("offline");
    });
    expect(account).toEqual({ signedIn: true, checked: false });
  });
});

describe("store: the background service", () => {
  it("reads the version and start time from the handshake", async () => {
    const client = fakeClient({
      daemonVersion: "0.2.1",
      daemonStartedAt: "2026-12-14T08:00:00.000Z",
    });
    const { store } = await make(client);
    expect(store.getState().service).toEqual({
      version: "0.2.1",
      startedAt: "2026-12-14T08:00:00.000Z",
    });
  });

  it("leaves the start time out for an older daemon", async () => {
    const { store } = await make(fakeClient({ daemonVersion: "0.1.9" }));
    expect(store.getState().service).toEqual({ version: "0.1.9" });
  });

  it("stays stopped after a stop from the app, and connects again on resume", async () => {
    const first = fakeClient({ sessions: [session(1)] });
    const second = fakeClient({ sessions: [session(1), session(2)] });
    let opens = 0;
    const { store } = await make(first, {
      watchMs: 20,
      backoffMs: [10],
      connect: async () => {
        opens++;
        return opens === 1 ? first : second;
      },
    });
    await store.actions.pauseService();
    expect(first.closed).toBe(true);
    expect(store.getState().connection).toBe("stopped");
    expect(store.getState().service?.heldStopped).toBe(true);
    // The watch timer runs many times: nothing connects again by itself.
    await new Promise((r) => setTimeout(r, 150));
    expect(opens).toBe(1);
    expect(store.getState().connection).toBe("stopped");
    await expect(store.actions.send("x", "hi")).rejects.toThrow(/Stop or start Conveno/);

    await store.actions.resumeService();
    expect(opens).toBe(2);
    expect(store.getState().connection).toBe("ready");
    expect(store.getState().service?.heldStopped).toBeUndefined();
    expect(store.getState().sessions).toHaveLength(2);
  });

  it("stays paused, with the reason, when the service will not start", async () => {
    const first = fakeClient();
    let opens = 0;
    const { store } = await make(first, {
      watchMs: 20,
      backoffMs: [10],
      connect: async () => {
        opens++;
        if (opens === 1) return first;
        throw new Error("The service did not start.");
      },
    });
    await store.actions.pauseService();
    await expect(store.actions.resumeService()).rejects.toThrow("The service did not start.");
    await new Promise((r) => setTimeout(r, 100));
    expect(opens).toBe(2);
    expect(store.getState().connection).toBe("stopped");
  });

  it("checks a folder: home shorthand, relative to the launch folder, and plain errors", async () => {
    const { store, ctx } = await make();
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    await mkdir(join(ctx.home, "code"), { recursive: true });
    await writeFile(join(ctx.home, "file.txt"), "x");
    await expect(store.actions.resolveFolder("~/code")).resolves.toBe(join(ctx.home, "code"));
    await expect(store.actions.resolveFolder("~")).resolves.toBe(ctx.home);
    await expect(store.actions.resolveFolder(join(ctx.home, "code"))).resolves.toBe(
      join(ctx.home, "code"),
    );
    await expect(store.actions.resolveFolder("~/nope")).rejects.toThrow(
      "There is no folder called ~/nope.",
    );
    await expect(store.actions.resolveFolder("~/file.txt")).rejects.toThrow("is a file");
    await expect(store.actions.resolveFolder("  ")).rejects.toThrow("Type a folder.");
  });
});
