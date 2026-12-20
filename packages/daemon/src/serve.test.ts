import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HostedWakeIo, HostedWakeRequest } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

// agy's `remote-control serve`: one process, one MCP session, many chats. Each chat is a session.

const SERVE = 7000;
const CONV_A = "68953f63-0000-4000-8000-00000000000a";
const CONV_B = "85804c91-0000-4000-8000-00000000000b";
const SUB = "11111111-0000-4000-8000-0000000000ff";

interface Row {
  id: string;
  name: string;
  cwd: string;
  status: string;
  nativeId?: string;
  variant?: string;
  repo?: { root: string };
  needsYou?: { id: string }[];
}

/** A fake wake host that keeps each wake until the test ends it. */
function fakeHost() {
  const started: HostedWakeRequest[] = [];
  const stoppedIds: string[] = [];
  return {
    started,
    stoppedIds,
    host: {
      exeNames: ["agy", "agy.exe"],
      start: (req: HostedWakeRequest) => {
        started.push(req);
        let end: () => void = () => undefined;
        const done = new Promise<void>((r) => {
          end = r;
        });
        return {
          stop: () => {
            stoppedIds.push(req.nativeId);
            end();
          },
          done,
        };
      },
    },
  };
}

let h: Harness;
let c: RawClient;
let wakes: ReturnType<typeof fakeHost>;
let hopnyx: string;
let huntx: string;

beforeEach(async () => {
  wakes = fakeHost();
  h = await startHarness({ wakeHosts: { antigravity: wakes.host } });
  c = await h.authed();
  hopnyx = join(h.dir, "hopnyx");
  huntx = join(h.dir, "huntx");
  mkdirSync(join(hopnyx, ".git"), { recursive: true });
  mkdirSync(join(huntx, ".git"), { recursive: true });
});
afterEach(async () => {
  await h.stop();
});

/** The serve's MCP session, registered the way the MCP server does (it read its command line). */
const serveMcp = (hostPid = SERVE) =>
  register(c, { cli: "antigravity", cwd: "/root", pid: 9001, hostPid, variant: "serve" });

/** A hook (or an MCP call) of a chat. */
const bindChat = (nativeId: string, over: Record<string, unknown> = {}) =>
  c.call("session.bind", {
    cli: "antigravity",
    nativeId,
    hostPid: SERVE,
    turnStart: true,
    ...over,
  });

const list = async (includeOffline = false) =>
  (await c.call("session.list", { includeOffline })).sessions as unknown as Row[];

describe("agy serve host", () => {
  it("makes one session per chat, in the chat's folder, with its conversation as native id", async () => {
    await serveMcp();
    const a = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    const b = (await bindChat(CONV_B, { workspace: huntx })).session as unknown as Row;
    expect(a.id).not.toBe(b.id);
    expect(a.cwd).toBe(hopnyx);
    expect(a.nativeId).toBe(CONV_A);
    expect(a.name).toBe("antigravity@hopnyx-1");
    expect(a.repo?.root).toBe(hopnyx);
    expect(b.cwd).toBe(huntx);
    expect(b.nativeId).toBe(CONV_B);
    expect(b.name).toBe("antigravity@huntx-1");
    // Clients before 0.2.8 know only the `app` variant and reject a list with another value.
    for (const s of await list(true)) {
      expect((s as unknown as { variant?: string }).variant).toBeUndefined();
      expect((s as unknown as { serve?: boolean }).serve).toBe(true);
    }
    // The serve's own MCP session is hidden; the chats are listed.
    expect((await list()).map((s) => s.name).sort()).toEqual(
      ["antigravity@huntx-1", "antigravity@hopnyx-1"].sort(),
    );
    // The same chat again is the same session, and its nativeId never moves to another chat.
    expect(((await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row).id).toBe(
      a.id,
    );
    expect(((await bindChat(CONV_B, { turnStart: false })).session as unknown as Row).id).toBe(
      b.id,
    );
    const all = (await list()).map((s) => s.nativeId).sort();
    expect(all).toEqual([CONV_A, CONV_B].sort());
  });

  it("names a second chat in the same folder with the next number", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    const b = (await bindChat(CONV_B, { workspace: hopnyx })).session as unknown as Row;
    expect(b.name).toBe("antigravity@hopnyx-2");
  });

  it("starts an MCP-made chat in the serve's folder and moves it when a hook names the workspace", async () => {
    await serveMcp();
    // An MCP call has no workspace.
    const first = (await bindChat(CONV_A, { turnStart: false })).session as unknown as Row;
    expect(first.cwd).toBe("/root");
    // The hidden MCP session already took antigravity@root-1.
    expect(first.name).toBe("antigravity@root-2");
    const moved = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    expect(moved.id).toBe(first.id);
    expect(moved.cwd).toBe(hopnyx);
    expect(moved.name).toBe("antigravity@hopnyx-1");
  });

  it("with holderOnly makes no session", async () => {
    await serveMcp();
    expect((await bindChat(CONV_A, { holderOnly: true })).session).toBeNull();
    expect(await list()).toEqual([]);
  });

  it("makes nothing for a host that is not a serve host", async () => {
    await register(c, { cli: "antigravity", cwd: hopnyx, pid: 9002, hostPid: 8000 });
    const r = await c.call("session.bind", {
      cli: "antigravity",
      nativeId: CONV_A,
      hostPid: 8000,
      turnStart: true,
      workspace: huntx,
    });
    // The plain window's session takes the conversation, as before; it stays in its folder.
    expect((r.session as unknown as Row).cwd).toBe(hopnyx);
    expect(await list()).toHaveLength(1);
  });

  it("keeps turns, needs and mail per chat", async () => {
    await serveMcp();
    const a = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    const b = (await bindChat(CONV_B, { workspace: huntx })).session as unknown as Row;
    await c.call("turn.start", { sessionId: a.id });
    await c.call("turn.start", { sessionId: b.id });
    expect((await list()).map((s) => s.status)).toEqual(["busy", "busy"]);
    await c.call("needs.set", {
      sessionId: a.id,
      need: { kind: "question", id: "agy-question", text: "Which one?", answerable: "in-window" },
    });
    await c.call("turn.end", { sessionId: b.id, allowContinue: false });
    const rows = await list();
    const ra = rows.find((s) => s.id === a.id);
    const rb = rows.find((s) => s.id === b.id);
    expect(ra?.status).toBe("busy");
    expect(rb?.status).toBe("idle");
    expect(ra?.needsYou?.map((n) => n.id)).toEqual(["agy-question"]);
    expect(rb?.needsYou).toBeUndefined();
    // Mail for one chat is delivered to that chat only.
    const sender = (await register(c, { cli: "claude", cwd: hopnyx, name: "other" })).session;
    await c.call("message.send", {
      sessionId: sender.id,
      to: b.name,
      kind: "text",
      body: { text: "for b" },
    });
    const forA = await c.call("message.deliver", { sessionId: a.id });
    const forB = await c.call("message.deliver", { sessionId: b.id });
    expect(forA.messages).toHaveLength(0);
    expect(forB.messages).toHaveLength(1);
  });

  it("hands mail to the chat's own session through its hook binding", async () => {
    await serveMcp();
    const a = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    const sender = (await register(c, { cli: "claude", cwd: hopnyx, name: "other" })).session;
    await c.call("message.send", {
      sessionId: sender.id,
      to: a.name,
      kind: "text",
      body: { text: "hello chat a" },
    });
    // The PreInvocation hook of that chat finds its session by the conversation.
    const again = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    const got = await c.call("message.deliver", { sessionId: again.id });
    expect(got.messages.map((m) => (m.body as { text: string }).text)).toEqual(["hello chat a"]);
  });

  it("does not let the serve's MCP process re-register onto a chat", async () => {
    const mcp = (await serveMcp()).session;
    const a = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    // The MCP server restarts under the same serve process.
    const again = (await serveMcp()).session;
    expect(again.id).toBe(mcp.id);
    expect(again.id).not.toBe(a.id);
  });

  it("takes every chat offline when the serve process exits", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await bindChat(CONV_B, { workspace: huntx });
    // A chat session has no MCP heartbeat: it stays online as long as the serve process lives.
    h.clock.ms += 10 * 60_000;
    h.daemon.sweep();
    expect(await list()).toHaveLength(2);
    h.dead.add(SERVE);
    h.daemon.sweep();
    expect(await list()).toHaveLength(0);
    const all = await list(true);
    // The two chats and the host's own session.
    expect(all.map((s) => s.status)).toEqual(["offline", "offline", "offline"]);
  });

  it("brings a chat back under a new serve process with its id", async () => {
    await serveMcp();
    const a = (await bindChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    h.dead.add(SERVE);
    h.daemon.sweep();
    await register(c, {
      cli: "antigravity",
      cwd: "/root",
      pid: 9003,
      hostPid: 7100,
      variant: "serve",
    });
    const back = (await bindChat(CONV_A, { hostPid: 7100, workspace: hopnyx }))
      .session as unknown as Row;
    expect(back.id).toBe(a.id);
    expect(back.status).not.toBe("offline");
  });
});

describe("agy serve host wakes", () => {
  const params = (nativeId: string, over: Record<string, unknown> = {}) => ({
    cli: "antigravity",
    nativeId,
    exe: "/root/.local/bin/agy",
    env: {
      ANTIGRAVITY_CONVERSATION_ID: nativeId,
      ANTIGRAVITY_CSRF_TOKEN: "secret-token",
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567",
    },
    hostPid: SERVE,
    ...over,
  });

  it("keeps a wake per chat: a second chat's relay does not replace the first", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await bindChat(CONV_B, { workspace: huntx });
    expect(await c.call("wake.host", params(CONV_A))).toEqual({ hosted: true });
    // The route is the process's: the other chat is woken with it at once.
    const second = await c.call("wake.host", params(CONV_B));
    expect(second.hosted).toBe(true);
    // Chat B's own request replaces the wake the route started for it; chat A's wake runs on.
    expect(wakes.stoppedIds).toEqual([CONV_B]);
    const forB = wakes.started.filter((r) => r.nativeId === CONV_B).at(-1);
    expect(forB?.serve).toBe(true);
    expect(forB?.hostPid).toBe(SERVE);
    expect(forB?.env.ANTIGRAVITY_CSRF_TOKEN).toBe("secret-token");
    // Both chats keep their own conversation in the request.
    expect(new Set(wakes.started.map((r) => r.nativeId))).toEqual(new Set([CONV_A, CONV_B]));
  });

  it("wakes a chat that is new after the route is known, with the kept token", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await c.call("wake.host", params(CONV_A));
    const before = wakes.started.length;
    await bindChat(CONV_B, { workspace: huntx });
    const started = wakes.started.slice(before);
    expect(started.map((r) => r.nativeId)).toEqual([CONV_B]);
    expect(started[0]?.env.ANTIGRAVITY_CSRF_TOKEN).toBe("secret-token");
    // The chat that handed the route over does not leak its own conversation variable.
    expect(started[0]?.env.ANTIGRAVITY_CONVERSATION_ID).toBeUndefined();
  });

  it("takes a quiet hand-over without a token for another chat, using the kept route", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await bindChat(CONV_B, { workspace: huntx });
    // No route yet: a hand-over with no token cannot start a wake (the fake host needs none, so
    // only the route matters here).
    await c.call("wake.host", params(CONV_A));
    const r = await c.call("wake.host", {
      cli: "antigravity",
      nativeId: CONV_B,
      exe: "/root/.local/bin/agy",
      env: { ANTIGRAVITY_APP_DATA_DIR: "/root/.gemini/antigravity-cli" },
      hostPid: SERVE,
    });
    expect(r.hosted).toBe(true);
    const last = wakes.started.at(-1);
    expect(last?.nativeId).toBe(CONV_B);
    expect(last?.env.ANTIGRAVITY_CSRF_TOKEN).toBe("secret-token");
  });

  it("keeps one wake per window for a plain agy window", async () => {
    await register(c, { cli: "antigravity", cwd: hopnyx, pid: 9002, hostPid: 8000 });
    await c.call("wake.host", params(CONV_A, { hostPid: 8000 }));
    await c.call("wake.host", params(CONV_B, { hostPid: 8000 }));
    expect(wakes.stoppedIds).toEqual([CONV_A]);
    expect(wakes.started.every((r) => r.serve === undefined)).toBe(true);
  });
});

describe("agy serve host routes (agy restarts its server inside the same pid)", () => {
  /** A wake host that reads routes from a fake `cli-server.json` and lets the test end wakes. */
  function routedHost() {
    const record = { instance: "server A 43655", port: 43655 };
    const wakes: {
      req: HostedWakeRequest;
      io: HostedWakeIo;
      refreshed: number;
      end: () => void;
    }[] = [];
    const host = {
      exeNames: ["agy", "agy.exe"],
      start: (req: HostedWakeRequest, io: HostedWakeIo) => {
        let end: () => void = () => undefined;
        const done = new Promise<void>((r) => {
          end = r;
        });
        const w = { req, io, refreshed: 0, end };
        wakes.push(w);
        return {
          stop: () => end(),
          done,
          refresh: () => {
            w.refreshed++;
          },
        };
      },
      resolveServe: async (pid: number) =>
        pid === SERVE
          ? {
              exe: "/root/.local/bin/agy",
              env: {
                ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${record.port}`,
                ANTIGRAVITY_CSRF_TOKEN: "record-token",
              },
              instance: record.instance,
            }
          : undefined,
    };
    return { record, wakes, host };
  }
  let r: ReturnType<typeof routedHost>;
  beforeEach(async () => {
    r = routedHost();
    await h.restart({ wakeHosts: { antigravity: r.host } });
    c = await h.authed();
  });
  const chat = async () =>
    (await list()).find((s) => s.nativeId === CONV_A) as Row & {
      wakeable?: boolean;
      wakeIssue?: string;
    };

  it("wakes a chat with the route agy's record gives, with no relay hand-over", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await vi.waitFor(() => expect(r.wakes).toHaveLength(1));
    expect(r.wakes[0]?.req).toMatchObject({ nativeId: CONV_A, serve: true, hostPid: SERVE });
    expect(r.wakes[0]?.req.env.ANTIGRAVITY_LS_ADDRESS).toBe("127.0.0.1:43655");
  });

  it("a stale route ends the wake with a reason: not wakeable, logged, and re-armed only by a new route or the relay", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await vi.waitFor(() => expect(r.wakes).toHaveLength(1));
    const w = r.wakes[0];
    w?.io.stale?.("port 43655 refused");
    w?.io.log("ended (route_stale: port 43655 refused)");
    w?.end();
    await vi.waitFor(async () => expect((await chat()).wakeIssue).toBe("port 43655 refused"));
    expect((await chat()).wakeable).toBe(false);
    expect((await chat()).status).not.toBe("offline");
    // More hooks with the same dead route start nothing.
    await bindChat(CONV_A);
    await new Promise((res) => setTimeout(res, 20));
    expect(r.wakes).toHaveLength(1);
    // The Stop hook hands the chat over again: the same dead route is refused, so the hook asks
    // for the relay step instead.
    const stop = {
      cli: "antigravity",
      nativeId: CONV_A,
      exe: "/root/.local/bin/agy",
      env: { ANTIGRAVITY_APP_DATA_DIR: "/root/.gemini/antigravity-cli" },
      hostPid: SERVE,
    };
    expect(await c.call("wake.host", stop)).toEqual({ hosted: false });
    // agy rewrote its record (new port): the next turn end re-arms the wake.
    r.record.instance = "server B 39481";
    r.record.port = 39481;
    expect(await c.call("wake.host", stop)).toEqual({ hosted: true });
    expect(r.wakes[1]?.req.env.ANTIGRAVITY_LS_ADDRESS).toBe("127.0.0.1:39481");
    // Its listener connects: the issue is gone.
    const id = (await chat()).id;
    await c.call("turn.wake", { sessionId: id, listenerId: "relay-listener-1", nativeId: CONV_A });
    expect((await chat()).wakeIssue).toBeUndefined();
    await h.daemon.close();
    const log = readFileSync(join(h.dir, "logs", "daemon.log"), "utf8");
    expect(log).toContain(
      `wake of the antigravity serve chat ${CONV_A.slice(0, 8)} (pid ${SERVE}): ended (route_stale: port 43655 refused)`,
    );
    expect(log).not.toContain("record-token");
  });

  it("a relay hand-over still works as the fallback when agy writes no record", async () => {
    r.host.resolveServe = async () => undefined;
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await new Promise((res) => setTimeout(res, 20));
    expect(r.wakes).toHaveLength(0);
    const handed = await c.call("wake.host", {
      cli: "antigravity",
      nativeId: CONV_A,
      exe: "/root/.local/bin/agy",
      env: { ANTIGRAVITY_CSRF_TOKEN: "relay-token", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567" },
      hostPid: SERVE,
    });
    expect(handed).toEqual({ hosted: true });
    expect(r.wakes[0]?.req.env.ANTIGRAVITY_CSRF_TOKEN).toBe("relay-token");
  });

  it("a hook of the host and a new MCP registration under the same pid make its wakes look again", async () => {
    await serveMcp();
    await bindChat(CONV_A, { workspace: hopnyx });
    await vi.waitFor(() => expect(r.wakes).toHaveLength(1));
    const w = r.wakes[0];
    const before = w?.refreshed ?? 0;
    await bindChat(CONV_A);
    expect(w?.refreshed).toBe(before + 1);
    // agy started a new `conveno mcp` for the restarted server, under the same serve pid.
    await serveMcp();
    expect(w?.refreshed).toBe(before + 2);
    expect(r.wakes).toHaveLength(1);
  });
});

describe("agy serve host subagents", () => {
  it("makes no session for a subagent: its hook names the root conversation", async () => {
    await serveMcp();
    // The adapter binds the root conversation for a subagent's tool hook, and ignores its other
    // hooks, so the subagent's own id never reaches the daemon.
    await bindChat(CONV_A, { workspace: hopnyx, turnStart: false });
    expect(await list()).toHaveLength(1);
    expect(SUB).not.toBe(CONV_A);
  });
});

// The Antigravity desktop app: one language server (hub), one MCP server, many chats.
describe("antigravity app host", () => {
  const HUB = 7100;
  const hubMcp = () =>
    register(c, {
      cli: "antigravity",
      cwd: "/root/Antigravity",
      pid: 9101,
      hostPid: HUB,
      variant: "hub",
    });
  const hubChat = (nativeId: string, over: Record<string, unknown> = {}) =>
    c.call("session.bind", {
      cli: "antigravity",
      nativeId,
      hostPid: HUB,
      turnStart: true,
      ...over,
    });

  it("makes a row per chat in its workspace, listed as the app with serve, MCP row hidden", async () => {
    await hubMcp();
    const a = (await hubChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    const b = (await hubChat(CONV_B, { workspace: hopnyx })).session as unknown as Row;
    const o = (await hubChat(SUB, { workspace: huntx })).session as unknown as Row;
    expect([a.name, b.name]).toEqual(["antigravity@hopnyx-1", "antigravity@hopnyx-2"]);
    expect(a.cwd).toBe(hopnyx);
    expect(o.cwd).toBe(huntx);
    const rows = await list(true);
    expect(rows).toHaveLength(3);
    for (const s of rows as unknown as { variant?: string; serve?: boolean }[]) {
      expect(s.variant).toBe("app");
      expect(s.serve).toBe(true);
    }
    expect((await list()).map((s) => s.nativeId).sort()).toEqual([CONV_A, CONV_B, SUB].sort());
  });

  it("takes chats offline when the host exits and revives them under a new host", async () => {
    await hubMcp();
    const a = (await hubChat(CONV_A, { workspace: hopnyx })).session as unknown as Row;
    h.dead.add(HUB);
    h.daemon.sweep();
    expect((await list(true)).every((s) => s.status === "offline")).toBe(true);
    await register(c, {
      cli: "antigravity",
      cwd: "/root/Antigravity",
      pid: 9102,
      hostPid: 7101,
      variant: "hub",
    });
    const back = (await hubChat(CONV_A, { workspace: hopnyx, hostPid: 7101 }))
      .session as unknown as Row;
    expect(back.id).toBe(a.id);
    expect(back.status).not.toBe("offline");
  });

  it("starts no wake for the app's chats", async () => {
    await hubMcp();
    await hubChat(CONV_A, { workspace: hopnyx });
    const r = await c.call("wake.host", {
      cli: "antigravity",
      nativeId: CONV_A,
      exe: "C:\\x\\language_server.exe",
      env: { ANTIGRAVITY_CSRF_TOKEN: "t", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:1" },
      hostPid: HUB,
    });
    expect(r.hosted).toBe(false);
    await hubChat(CONV_B, { workspace: huntx });
    expect(wakes.started).toEqual([]);
  });
});
