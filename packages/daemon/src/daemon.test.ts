import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { clientProof, daemonProof, newAuthNonce } from "@conveno/core";
import { PROTOCOL_VERSION, RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonAlreadyRunningError } from "./lifecycle.js";
import { DAEMON_VERSION, KEEP_WITHOUT_MAIL_MS, startDaemon } from "./server.js";
import { MIGRATIONS, Store } from "./store.js";
import { bodyOf, type Harness, RawClient, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

const text = (to: string, sessionId: string, body = "hi", extra: Record<string, unknown> = {}) => ({
  sessionId,
  to,
  kind: "text",
  body: { text: body },
  ...extra,
});

describe("handshake and auth", () => {
  const hello = (c: RawClient, nonce = newAuthNonce(), over: Record<string, unknown> = {}) =>
    c.rpc("hello", { protocolVersion: PROTOCOL_VERSION, client: "mcp", nonce, ...over });

  it("answers hello with a proof of the token and a fresh challenge", async () => {
    const c = await h.client();
    const nonce = newAuthNonce();
    const r = await hello(c, nonce);
    expect(r.result?.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(r.result?.daemonVersion).toBe(DAEMON_VERSION);
    expect(r.result?.proof).toBe(daemonProof(h.token(), nonce));
    expect(r.result?.challenge ?? "").toMatch(/^[0-9a-f]{64}$/);
    const other = await hello(await h.client());
    expect(other.result?.challenge ?? "").not.toBe(r.result?.challenge ?? "");
  });

  it("never sees or reveals the token on the wire", async () => {
    const c = await h.client();
    const r = await hello(c);
    expect(JSON.stringify(r)).not.toContain(h.token());
  });

  it("lets a client with the right proof in, and only then", async () => {
    const c = await h.client();
    const r = await hello(c);
    expect((await c.rpc("session.list", {})).error?.code).toBe(RpcErrorCode.Unauthorized);
    const ok = await c.rpc("auth", { proof: clientProof(h.token(), r.result?.challenge ?? "") });
    expect(ok.result).toEqual({ ok: true });
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("rejects a wrong proof with Unauthorized and closes the connection", async () => {
    const c = await h.client();
    await hello(c);
    const r = await c.rpc("auth", { proof: clientProof("not the token", "ab".repeat(32)) });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
    await c.waitClosed();
  });

  it("rejects a proof for another challenge", async () => {
    const c = await h.client();
    await hello(c);
    const r = await c.rpc("auth", { proof: clientProof(h.token(), "cd".repeat(32)) });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("rejects auth before hello", async () => {
    const c = await h.client();
    const r = await c.rpc("auth", { proof: "ab".repeat(32) });
    expect(r.error?.code).toBe(RpcErrorCode.Unauthorized);
  });

  it("rejects an unsupported protocol version with VersionMismatch", async () => {
    const c = await h.client();
    const r = await hello(c, newAuthNonce(), { protocolVersion: "conveno/99" });
    expect(r.error?.code).toBe(RpcErrorCode.VersionMismatch);
    expect(r.error?.message).toContain("conveno/1");
  });

  it("closes a connection that does not finish the handshake in time", async () => {
    await h.stop();
    h = await startHarness({ authTimeoutMs: 150 });
    const c = await h.client();
    await c.waitClosed();
  });

  it("keeps a connection that finished the handshake open past the handshake timeout", async () => {
    await h.stop();
    h = await startHarness({ authTimeoutMs: 150 });
    const c = await h.authed();
    await new Promise((r) => setTimeout(r, 400));
    expect(c.closed).toBe(false);
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("answers every method but hello and auth with Unauthorized before the handshake", async () => {
    const c = await h.client();
    for (const [method, params] of [
      ["session.list", {}],
      ["session.register", { cli: "claude", cwd: "/x" }],
      ["no.such.method", {}],
      ["owner.send", { to: "x", text: "y" }],
    ] as const) {
      const r = await c.rpc(method, params);
      expect(r.error?.code, method).toBe(RpcErrorCode.Unauthorized);
    }
  });

  it("creates the token file with mode 0600 and keeps it across restarts", async () => {
    const before = h.token();
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    if (process.platform !== "win32") {
      expect(statSync(join(h.dir, "daemon.token")).mode & 0o777).toBe(0o600);
    }
    await h.restart();
    expect(h.token()).toBe(before);
  });
});

describe("protocol errors", () => {
  it("reports invalid JSON for that line only and keeps the connection", async () => {
    const c = await h.authed();
    c.raw("{not json\n");
    expect((await c.nextReply()).error?.code).toBe(RpcErrorCode.ParseError);
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("rejects non-request JSON, notifications and bad envelopes with InvalidRequest", async () => {
    const c = await h.authed();
    c.raw('{"jsonrpc":"2.0","method":"session.list"}\n');
    expect((await c.nextReply()).error?.code).toBe(RpcErrorCode.InvalidRequest);
    c.raw("[1,2]\n");
    expect((await c.nextReply()).error?.code).toBe(RpcErrorCode.InvalidRequest);
    c.raw('{"jsonrpc":"1.0","id":5,"method":"session.list"}\n');
    const r = await c.nextReply();
    expect(r.error?.code).toBe(RpcErrorCode.InvalidRequest);
    expect(r.id).toBe(5);
  });

  it("rejects invalid params with InvalidParams and issue data", async () => {
    const c = await h.authed();
    const r = await c.rpc("session.register", { cli: "emacs", cwd: "/x" });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(Array.isArray(r.error?.data)).toBe(true);
  });

  it("rejects an unknown method with MethodNotFound", async () => {
    const c = await h.authed();
    expect((await c.rpc("nope", {})).error?.code).toBe(RpcErrorCode.MethodNotFound);
  });

  it("returns MethodNotFound for spawn and removed methods", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    const sid = session.id;
    const calls: [string, Record<string, unknown>][] = [
      ["spawn.request", { sessionId: sid, cli: "claude", prompt: "go" }],
      ["session.peek", { sessionId: sid, target: "claude@proj-1" }],
      ["ticket.create", { sessionId: sid }],
      ["owner.inbox", {}],
      ["session.forget", {}],
    ];
    for (const [m, p] of calls) {
      expect((await c.rpc(m, p)).error?.code, m).toBe(RpcErrorCode.MethodNotFound);
    }
  });

  it("answers a line over 1 MiB with one error and resyncs at the next line", async () => {
    const c = await h.authed();
    c.raw(`${"x".repeat(1024 * 1024 + 10)}\n`);
    const r = await c.nextReply();
    expect(r.error?.code).toBe(RpcErrorCode.InvalidRequest);
    expect(r.error?.message).toContain("1 MiB");
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("handles requests split across chunks and several per chunk", async () => {
    const c = await h.authed();
    const line = '{"jsonrpc":"2.0","id":"a","method":"session.list"}\n';
    c.raw(line.slice(0, 10));
    await new Promise((r) => setTimeout(r, 20));
    c.raw(line.slice(10) + line.replace('"a"', '"b"'));
    const first = await c.nextReply();
    const second = await c.nextReply();
    expect([first.id, second.id]).toEqual(["a", "b"]);
  });
});

describe("sessions", () => {
  it("assigns names <cli>@<basename>-<n> with the lowest free n", async () => {
    const c = await h.authed();
    const cwd = join(tmpdir(), "My Project");
    const a = await register(c, { cwd });
    const b = await register(c, { cwd });
    const x = await register(c, { cwd, cli: "codex" });
    expect(a.session.name).toBe("claude@my-project-1");
    expect(b.session.name).toBe("claude@my-project-2");
    expect(x.session.name).toBe("codex@my-project-1");
    await c.call("session.unregister", { sessionId: a.session.id });
    const again = await register(c, { cwd });
    expect(again.session.name).toBe("claude@my-project-1");
  });

  it("uses the git root basename when cwd is inside a repository", async () => {
    const root = mkdtempSync(join(tmpdir(), "convenod-repo-"));
    try {
      const repo = join(root, "api");
      mkdirSync(join(repo, ".git"), { recursive: true });
      mkdirSync(join(repo, "src", "deep"), { recursive: true });
      const c = await h.authed();
      const { session } = await register(c, { cwd: join(repo, "src", "deep") });
      expect(session.name).toBe("claude@api-1");
      expect(session.repo?.root).toBe(repo);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("shows a helper's model label in session.list", async () => {
    const c = await h.authed();
    const { session } = await register(c, { cli: "claude", model: "sonnet · high" });
    expect(session.model).toBe("sonnet · high");
    const { sessions } = await c.call("session.list", {});
    expect(sessions.find((x) => x.id === session.id)?.model).toBe("sonnet · high");
  });

  it("learns a helper's model label again from its heartbeat", async () => {
    const c = await h.authed();
    const { session } = await register(c, { cli: "claude" });
    expect(session.model).toBeUndefined();
    await c.call("session.heartbeat", { sessionId: session.id, model: "opus · max" });
    const { sessions } = await c.call("session.list", {});
    expect(sessions.find((x) => x.id === session.id)?.model).toBe("opus · max");
  });

  it("strips escape and control characters from a model label", async () => {
    const c = await h.authed();
    const { session } = await register(c, { cli: "claude", model: "son\x1b]0;pwned\x07net\n" });
    expect(session.model).toBe("son ]0;pwned net");
    await c.call("session.heartbeat", { sessionId: session.id, model: "\x1b[2Jopus\r\x9b" });
    const { sessions } = await c.call("session.list", {});
    expect(sessions.find((x) => x.id === session.id)?.model).toBe("[2Jopus");
  });

  it("returns a full wire session on register", async () => {
    const c = await h.authed();
    const { session } = await register(c, {
      cli: "opencode",
      cliVersion: "1.2.3",
      pid: 4001,
      hostPid: 4000,
      hostPids: [4000, 3999],
    });
    expect(session).toMatchObject({
      cli: "opencode",
      cliVersion: "1.2.3",
      status: "idle",
      isOrchestrator: false,
      deliveryTier: "inbox",
      spawned: false,
      spawnDepth: 0,
      pid: 4001,
      hostPid: 4000,
      hostPids: [4000, 3999],
      startedAt: "2026-11-27T09:00:00.000Z",
      lastSeenAt: "2026-11-27T09:00:00.000Z",
    });
    expect(session.deviceId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect((await register(c)).session.deliveryTier).toBe("next_turn");
  });

  it("stores spawned and shows it in the list, with spawnedBy left unset for a person's spawn", async () => {
    const c = await h.authed();
    const { session } = await register(c, { name: "helper-a", spawned: true });
    expect(session).toMatchObject({ spawned: true, spawnDepth: 0 });
    expect(session.spawnedBy).toBeUndefined();
    const listed = (await c.call("session.list", {})) as {
      sessions: { name: string; spawned: boolean }[];
    };
    expect(listed.sessions.find((s) => s.name === "helper-a")?.spawned).toBe(true);
    expect((await register(c)).session.spawned).toBe(false);
  });

  it("gives the CLIs whose hooks add context a next_turn tier, and the others inbox", async () => {
    const c = await h.authed();
    for (const cli of ["claude", "codex"]) {
      expect((await register(c, { cli })).session.deliveryTier, cli).toBe("next_turn");
    }
    expect((await register(c, { cli: "opencode" })).session.deliveryTier).toBe("inbox");
  });

  it("honours a requested name and rejects a clash with Conflict", async () => {
    const c = await h.authed();
    expect((await register(c, { name: "alpha" })).session.name).toBe("alpha");
    const r = await c.rpc("session.register", { cli: "claude", cwd: "/x", name: "alpha" });
    expect(r.error?.code).toBe(RpcErrorCode.Conflict);
  });

  it("renames, rejects clashes and keeps the old name when it fails", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha" })).session;
    await register(c, { name: "beta" });
    expect((await c.call("session.rename", { sessionId: a.id, name: "gamma" })).session.name).toBe(
      "gamma",
    );
    const clash = await c.rpc("session.rename", { sessionId: a.id, name: "beta" });
    expect(clash.error?.code).toBe(RpcErrorCode.Conflict);
    const reserved = await c.rpc("session.rename", { sessionId: a.id, name: "orchestrator" });
    expect(reserved.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect((await c.call("session.list", {})).sessions.map((s) => s.name)).toContain("gamma");
  });

  it("sets and clears status text, rejects status offline", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    let r = await c.call("session.setStatus", {
      sessionId: session.id,
      status: "busy",
      statusText: "running tests",
    });
    expect(r.session).toMatchObject({ status: "busy", statusText: "running tests" });
    r = await c.call("session.setStatus", { sessionId: session.id, statusText: null });
    expect(r.session.status).toBe("busy");
    expect(r.session.statusText).toBeUndefined();
    const bad = await c.rpc("session.setStatus", { sessionId: session.id, status: "offline" });
    expect(bad.error?.code).toBe(RpcErrorCode.InvalidParams);
    const none = await c.rpc("session.setStatus", { sessionId: session.id });
    expect(none.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  it("strips control characters and extra whitespace from status text", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    const r = await c.call("session.setStatus", {
      sessionId: session.id,
      statusText: "  fixing\nbug\u0000  \u001b[31mred\r\n\tdone  ",
    });
    expect(r.session.statusText).toBe("fixing bug [31mred done");
    const blank = await c.call("session.setStatus", { sessionId: session.id, statusText: " \n " });
    expect(blank.session.statusText).toBeUndefined();
    const long = await c.rpc("session.setStatus", {
      sessionId: session.id,
      statusText: "x".repeat(201),
    });
    expect(long.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  it.each(["conveno", "orchestrator", "lead", "system", "user"])(
    "refuses the reserved name %s on register and rename with a plain message",
    async (name) => {
      const c = await h.authed();
      const reg = await c.rpc("session.register", { cli: "claude", cwd: "/x", name });
      expect(reg.error?.code).toBe(RpcErrorCode.InvalidParams);
      expect(reg.error?.message).toContain("reserved");
      const { session } = await register(c);
      const ren = await c.rpc("session.rename", { sessionId: session.id, name });
      expect(ren.error?.code).toBe(RpcErrorCode.InvalidParams);
      expect(ren.error?.message).toContain("reserved");
    },
  );

  it("lists online sessions with repo and cli filters", async () => {
    const c = await h.authed();
    const a = (await register(c, { cwd: join(tmpdir(), "one") })).session;
    await register(c, { cwd: join(tmpdir(), "two"), cli: "codex" });
    const gone = (await register(c, { cwd: join(tmpdir(), "one") })).session;
    await c.call("session.unregister", { sessionId: gone.id });
    const names = async (p: Record<string, unknown>) =>
      (await c.call("session.list", p)).sessions.map((s) => s.name);
    expect(await names({})).toEqual(["claude@one-1", "codex@two-1"]);
    expect(await names({ repo: "one" })).toEqual([a.name]);
    expect(await names({ repo: join(tmpdir(), "two") })).toEqual([]);
    expect(await names({ cli: "codex" })).toEqual(["codex@two-1"]);
  });

  describe("session.hostOf", () => {
    const table = [
      "410 405 cmd.exe /d /s /c conveno.cmd hook claude Stop",
      "405 300 bash -c conveno hook claude Stop",
      "300 200 claude.exe",
      "",
    ].join("\n");
    const io = (answer: string | null) => ({
      platform: "darwin" as const,
      readFile: async () => {
        throw new Error("ENOENT");
      },
      run: vi.fn(async () => answer),
    });

    it("reads nothing and says so when no session of that CLI is online", async () => {
      const processIo = io(table);
      await h.restart({ processIo });
      const c = await h.authed();
      await register(c, { cli: "codex", hostPid: 300, hostPids: [300] });
      const r = await c.call("session.hostOf", { cli: "claude", ppid: 410 });
      expect(r).toEqual({ online: false, complete: true });
      expect(processIo.run).not.toHaveBeenCalled();
    });

    it("walks up from the parent to the host CLI and skips Conveno's own launchers", async () => {
      await h.restart({ processIo: io(table) });
      const c = await h.authed();
      await register(c, { hostPid: 300, hostPids: [300] });
      const r = await c.call("session.hostOf", { cli: "claude", ppid: 410 });
      expect(r).toEqual({ online: true, complete: true, hostPid: 300 });
    });

    it("says `complete: false` and names no pid when the process table cannot be read", async () => {
      await h.restart({ processIo: io(null) });
      const c = await h.authed();
      await register(c, { hostPid: 300, hostPids: [300] });
      const r = await c.call("session.hostOf", { cli: "claude", ppid: 410 });
      expect(r).toEqual({ online: true, complete: false });
    });
  });

  describe("session.byHost", () => {
    const byHost = async (c: RawClient, pid: number) =>
      (await c.call("session.byHost", { pid })).session as { id: string } | null;

    it("matches the online session whose host pid equals the hook's, and nothing else", async () => {
      const c = await h.authed();
      expect(await byHost(c, 800)).toBeNull();
      // MCP server behind cmd.exe (900): the CLI is 800, its shell 700.
      const claude = (await register(c, { cli: "codex", hostPid: 800, hostPids: [900, 800, 700] }))
        .session;
      expect((await byHost(c, 800))?.id).toBe(claude.id);
      expect(await byHost(c, 555)).toBeNull();
    });

    it("never walks to ancestors: a pid that only appears in a raw chain does not match", async () => {
      const c = await h.authed();
      await register(c, { cli: "codex", hostPid: 800, hostPids: [900, 800, 700] });
      // 700 is the shared shell and 900 the launcher. An unregistered CLI must match neither.
      expect(await byHost(c, 700)).toBeNull();
      expect(await byHost(c, 900)).toBeNull();
    });

    it("keeps two CLIs in one terminal apart", async () => {
      const c = await h.authed();
      const a = (await register(c, { cli: "codex", hostPid: 800, hostPids: [900, 800, 700] }))
        .session;
      const b = (await register(c, { cli: "codex", hostPid: 810, hostPids: [910, 810, 700] }))
        .session;
      expect((await byHost(c, 800))?.id).toBe(a.id);
      expect((await byHost(c, 810))?.id).toBe(b.id);
      expect(await byHost(c, 820)).toBeNull();
    });

    describe("with a nativeId", () => {
      it("matches the session holding the id, and nothing when none does (no pid+cwd guess)", async () => {
        const c = await h.authed();
        const a = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" })).session;
        const b = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/b" })).session;
        await c.call("session.setNative", { sessionId: a.id, nativeId: "ses_a" });
        const by = async (nativeId: string, cwd: string) =>
          (await c.call("session.byHost", { pid: 800, cwd, nativeId })).session as {
            id: string;
          } | null;
        expect((await by("ses_a", "/work/b"))?.id).toBe(a.id);
        // b is alone in its folder, but the CLI named another session: not b's.
        expect(await by("ses_unknown", "/work/b")).toBeNull();
        expect(b.id).not.toBe(a.id);
      });

      it("gives a pid that holds its own session that session; one that holds none the id holder", async () => {
        const c = await h.authed();
        // One Claude session resumed in two terminals: B's MCP server took the id last.
        const a = (await register(c, { cli: "codex", hostPid: 800, hostPids: [900, 800, 700] }))
          .session;
        const b = (await register(c, { cli: "codex", hostPid: 810, hostPids: [910, 810, 710] }))
          .session;
        await c.call("session.setNative", { sessionId: b.id, nativeId: "ses_x" });
        const by = async (pid: number) =>
          (await c.call("session.byHost", { pid, nativeId: "ses_x" })).session as {
            id: string;
          } | null;
        expect((await by(810))?.id).toBe(b.id);
        expect((await by(800))?.id).toBe(a.id);
        // A process with no session of its own (an extension) finds the session by the id.
        expect((await by(820))?.id).toBe(b.id);
      });

      it("keeps matching an id holder with no host pid recorded", async () => {
        const c = await h.authed();
        const a = (await register(c)).session;
        await c.call("session.setNative", { sessionId: a.id, nativeId: "ses_y" });
        const r = await c.call("session.byHost", { pid: 800, nativeId: "ses_y" });
        expect((r.session as { id: string } | null)?.id).toBe(a.id);
      });
    });

    it("with includeOffline, finds a session that just went offline, online ones first", async () => {
      const c = await h.authed();
      const old = (await register(c, { cli: "codex", hostPid: 800 })).session;
      await c.call("session.unregister", { sessionId: old.id });
      const by = async () =>
        (await c.call("session.byHost", { pid: 800, includeOffline: true })).session as {
          id: string;
        } | null;
      expect(await byHost(c, 800)).toBeNull();
      expect((await by())?.id).toBe(old.id);
      const live = (await register(c, { cli: "codex", hostPid: 800 })).session;
      expect((await by())?.id).toBe(live.id);
    });

    describe("with a cwd", () => {
      const withCwd = async (c: RawClient, pid: number, cwd: string) =>
        (await c.call("session.byHost", { pid, cwd })).session as { id: string } | null;

      it("tells sessions of one host pid apart by folder, as OpenCode 2.x folders on one server", async () => {
        const c = await h.authed();
        const a = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" })).session;
        const b = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/b" })).session;
        expect((await withCwd(c, 800, "/work/a"))?.id).toBe(a.id);
        expect((await withCwd(c, 800, "/work/b/"))?.id).toBe(b.id);
        // Without a cwd the pid is still ambiguous.
        expect(await byHost(c, 800)).toBeNull();
      });

      it("matches nothing for a folder no session of that pid is in", async () => {
        const c = await h.authed();
        await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" });
        await register(c, { cli: "codex", hostPid: 800, cwd: "/work/b" });
        expect(await withCwd(c, 800, "/work/c")).toBeNull();
        expect(await withCwd(c, 801, "/work/a")).toBeNull();
      });

      it("still returns null for two sessions in the same folder", async () => {
        const c = await h.authed();
        await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" });
        await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" });
        expect(await withCwd(c, 800, "/work/a")).toBeNull();
      });

      it("ignores offline sessions in the folder", async () => {
        const c = await h.authed();
        const old = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" })).session;
        await c.call("session.unregister", { sessionId: old.id });
        const now = (await register(c, { cli: "codex", hostPid: 800, cwd: "/work/a" })).session;
        expect((await withCwd(c, 800, "/work/a"))?.id).toBe(now.id);
      });

      it("compares folders without case or separator differences on Windows", async () => {
        const win = await startHarness({
          platform: "win32",
        });
        try {
          const c = await win.authed();
          const a = (await register(c, { cli: "codex", hostPid: 800, cwd: "C:\\Work\\A" })).session;
          await register(c, { cli: "codex", hostPid: 800, cwd: "C:\\Work\\B" });
          expect((await withCwd(c, 800, "c:/work/a/"))?.id).toBe(a.id);
        } finally {
          await win.stop();
        }
      });

      it("is case sensitive off Windows", async () => {
        // The daemon compares with its platform option; pin it so the test
        // means the same on every runner.
        const posix = await startHarness({
          platform: "linux",
        });
        try {
          const c = await posix.authed();
          await register(c, { cli: "codex", hostPid: 800, cwd: "/work/A" });
          await register(c, { cli: "codex", hostPid: 800, cwd: "/work/B" });
          expect(await withCwd(c, 800, "/work/a")).toBeNull();
        } finally {
          await posix.stop();
        }
      });
    });

    it("returns null when two sessions share one host pid, never guessing", async () => {
      const c = await h.authed();
      await register(c, { cli: "codex", hostPid: 800 });
      await register(c, { cli: "codex", hostPid: 800 });
      expect(await byHost(c, 800)).toBeNull();
    });

    it("ignores offline sessions, so a stale one does not make a match ambiguous", async () => {
      const c = await h.authed();
      const old = (await register(c, { cli: "codex", hostPid: 800 })).session;
      const live = (await register(c, { cli: "codex", hostPid: 800 })).session;
      expect(await byHost(c, 800)).toBeNull();
      await c.call("session.unregister", { sessionId: old.id });
      expect((await byHost(c, 800))?.id).toBe(live.id);
      await c.call("session.unregister", { sessionId: live.id });
      expect(await byHost(c, 800)).toBeNull();
    });

    it("stores hostPid and the raw chain, and lists them", async () => {
      const c = await h.authed();
      const none = (await register(c)).session;
      expect(none.hostPid).toBeUndefined();
      expect(none.hostPids).toBeUndefined();
      const chained = (await register(c, { cli: "codex", hostPid: 20, hostPids: [30, 20, 10] }))
        .session;
      expect(chained).toMatchObject({ hostPid: 20, hostPids: [30, 20, 10] });
      const listed = (await c.call("session.list", {})).sessions.find((s) => s.id === chained.id);
      expect(listed).toMatchObject({ hostPid: 20, hostPids: [30, 20, 10] });
    });

    it("rejects a missing, non-positive or chain-shaped pid, and a bad register chain", async () => {
      const c = await h.authed();
      for (const params of [{}, { pid: 0 }, { pids: [1] }, { pid: "1" }]) {
        expect((await c.rpc("session.byHost", params)).error?.code).toBe(
          RpcErrorCode.InvalidParams,
        );
      }
      expect(
        (await c.rpc("session.register", { cli: "claude", cwd: "/x", hostPids: [] })).error?.code,
      ).toBe(RpcErrorCode.InvalidParams);
    });
  });

  it("liveness follows hostPid only; the raw chain's other pids may die or outlive the CLI", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 5102, hostPids: [5101, 5102, 5103] })).session;
    h.dead.add(5101);
    h.dead.add(5103);
    h.daemon.sweep();
    expect((await c.call("session.list", {})).sessions.map((s) => s.id)).toEqual([a.id]);
    h.dead.add(5102);
    h.daemon.sweep();
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("heartbeat updates lastSeenAt; unknown sessions are NotFound", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    h.clock.ms += 10_000;
    expect((await c.call("session.heartbeat", { sessionId: session.id })).lastSeenAt).toBe(
      "2026-11-27T09:00:10.000Z",
    );
    const r = await c.rpc("session.heartbeat", { sessionId: "01J0000000000000000000000A" });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("unregister marks the session offline and is idempotent", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    expect(await c.call("session.unregister", { sessionId: session.id })).toEqual({ ok: true });
    expect(await c.call("session.unregister", { sessionId: session.id })).toEqual({ ok: true });
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });
});

describe("session.remove", () => {
  it("deletes the row and its mail, and tells subscribers", async () => {
    const watcher = await h.authed();
    const actor = await h.authed();
    const w = (await register(watcher)).session;
    await watcher.call("events.subscribe", { sessionId: w.id });
    const x = (await register(actor)).session;
    await watcher.call("message.send", text(x.name, w.id, "for x"));
    expect((await actor.call("message.inbox", { sessionId: x.id })).messages).toHaveLength(1);
    expect(await actor.call("session.remove", { sessionId: x.id })).toEqual({ ok: true });
    const ids = (await watcher.call("session.list", { includeOffline: true })).sessions.map(
      (s) => s.id,
    );
    expect(ids).toEqual([w.id]);
    const gone = await actor.rpc("session.heartbeat", { sessionId: x.id });
    expect(gone.error?.code).toBe(RpcErrorCode.NotFound);
    expect(gone.error?.message).toContain("No session with id");
    await vi.waitFor(() =>
      expect(
        watcher.events.some(
          (e) =>
            e.event === "session.updated" &&
            e.data.change === "unregistered" &&
            e.data.session.id === x.id,
        ),
      ).toBe(true),
    );
  });

  it("clears the lead role when the removed session held it", async () => {
    const watcher = await h.authed();
    const actor = await h.authed();
    const w = (await register(watcher)).session;
    await watcher.call("events.subscribe", { sessionId: w.id });
    const x = (await register(actor)).session;
    await actor.call("orchestrator.claim", { sessionId: x.id });
    await actor.call("session.remove", { sessionId: x.id });
    expect((await watcher.call("session.list", {})).sessions.map((s) => s.isOrchestrator)).toEqual([
      false,
    ]);
    await vi.waitFor(() =>
      expect(
        watcher.events.some(
          (e) =>
            e.event === "orchestrator.changed" &&
            e.data.orchestrator === null &&
            e.data.previous === x.id,
        ),
      ).toBe(true),
    );
  });

  it("answers NotFound for a session that is not there", async () => {
    const c = await h.authed();
    const x = (await register(c)).session;
    await c.call("session.remove", { sessionId: x.id });
    const again = await c.rpc("session.remove", { sessionId: x.id });
    expect(again.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("gives a window that comes back its name again, even a renamed one", async () => {
    const c = await h.authed();
    const x = (await register(c, { pid: 4242 })).session;
    await c.call("session.rename", { sessionId: x.id, name: "api-fix" });
    await c.call("session.remove", { sessionId: x.id });
    const back = (await register(c, { pid: 4242 })).session;
    expect(back.id).not.toBe(x.id);
    expect(back.name).toBe("api-fix");
  });

  it("keeps the name only for the same process, and only if it is free", async () => {
    const c = await h.authed();
    const x = (await register(c, { pid: 4242 })).session;
    await c.call("session.rename", { sessionId: x.id, name: "api-fix" });
    await c.call("session.remove", { sessionId: x.id });
    const other = (await register(c, { pid: 5151 })).session;
    expect(other.name).not.toBe("api-fix");
    await c.call("session.rename", { sessionId: other.id, name: "api-fix" });
    const back = (await register(c, { pid: 4242 })).session;
    expect(back.name).not.toBe("api-fix");
  });

  it("lets a window that is still open register again", async () => {
    const c = await h.authed();
    const x = (await register(c)).session;
    await c.call("session.remove", { sessionId: x.id });
    const back = await register(c);
    expect(back.session.id).not.toBe(x.id);
    expect((await c.call("session.list", {})).sessions).toHaveLength(1);
  });
});

describe("orchestrator", () => {
  it("claims the role, flags the session and sends a granted system message", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    expect(await c.call("orchestrator.claim", { sessionId: a.id })).toEqual({
      orchestrator: a.id,
      previous: null,
    });
    const listed = (await c.call("session.list", {})).sessions[0];
    expect(listed?.isOrchestrator).toBe(true);
    const inbox = await c.call("message.inbox", { sessionId: a.id });
    expect(inbox.messages).toHaveLength(1);
    expect(inbox.messages[0]).toMatchObject({
      kind: "system",
      body: { event: "orchestrator.granted" },
    });
    expect(inbox.messages[0]?.fromName).toBeUndefined();
  });

  it("hands over: new holder granted, previous holder revoked, exactly one holder", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    const r = await c.call("orchestrator.claim", { sessionId: b.id });
    expect(r).toEqual({ orchestrator: b.id, previous: a.id });
    const flags = (await c.call("session.list", {})).sessions.map((s) => s.isOrchestrator);
    expect(flags).toEqual([false, true]);
    // The whole inbox comes newest first.
    const aMsgs = (await c.call("message.inbox", { sessionId: a.id, unreadOnly: false })).messages;
    expect(aMsgs.map((m) => bodyOf(m).event)).toEqual([
      "orchestrator.revoked",
      "orchestrator.granted",
    ]);
    expect(bodyOf(aMsgs[0]).detail).toContain(b.name);
    const bMsgs = (await c.call("message.inbox", { sessionId: b.id })).messages;
    expect(bMsgs).toHaveLength(1);
    expect(bodyOf(bMsgs[0]).detail).toContain(a.name);
  });

  it("claiming while already the holder changes nothing", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("message.inbox", { sessionId: a.id });
    expect(await c.call("orchestrator.claim", { sessionId: a.id })).toEqual({
      orchestrator: a.id,
      previous: null,
    });
    expect((await c.call("message.inbox", { sessionId: a.id })).messages).toEqual([]);
  });

  it("routes messages to orchestrator to whoever holds the role", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    const s = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    const first = await c.call("message.send", text("orchestrator", s.id, "one"));
    expect(first.deliveredTo).toEqual({ id: a.id, name: a.name, presence: "here" });
    await c.call("orchestrator.claim", { sessionId: b.id });
    const second = await c.call("message.send", text("orchestrator", s.id, "two"));
    expect(second.deliveredTo.id).toBe(b.id);
    expect(second.message.to).toBe("orchestrator");
  });

  it("routes messages to lead like orchestrator", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const s = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    const sent = await c.call("message.send", text("lead", s.id, "hi"));
    expect(sent.deliveredTo.id).toBe(a.id);
    expect(sent.message.to).toBe("lead");
  });

  it("delivers a handoff message with its body formatted", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const s = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    const sent = await c.call("message.send", {
      sessionId: s.id,
      to: "lead",
      kind: "handoff",
      body: { goal: "ship", state: "half done", nextSteps: ["test"], filesTouched: ["a.ts"] },
    } as never);
    expect(sent.message.kind).toBe("handoff");
    expect(sent.deliveredTo.id).toBe(a.id);
  });

  it("fails with NotFound and the documented text when nobody holds the role", async () => {
    const c = await h.authed();
    const s = (await register(c)).session;
    const r = await c.rpc("message.send", text("orchestrator", s.id));
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect(r.error?.message).toBe(
      "No session is the lead yet. Run become_lead in the session you want to use.",
    );
  });

  it("delivers lead to the spawner when nobody holds the role", async () => {
    const c = await h.authed();
    const main = (await register(c, { name: "main", hostPid: 50 })).session;
    const helper = (
      await register(c, { name: "helper", hostPid: 60, spawned: true, spawnedBy: main.id })
    ).session;
    const r = await c.call("message.send", text("lead", helper.id, "HELPER-OK-1"));
    expect(r.deliveredTo.id).toBe(main.id);
    // Someone holding the role still wins over the spawner.
    const other = (await register(c, { name: "other", hostPid: 70 })).session;
    await c.call("orchestrator.claim", { sessionId: other.id });
    expect((await c.call("message.send", text("lead", helper.id))).deliveredTo.id).toBe(other.id);
  });

  it("keeps the error when the spawner ended too", async () => {
    const c = await h.authed();
    const main = (await register(c, { name: "main", hostPid: 50, acp: true })).session;
    const helper = (
      await register(c, { name: "helper", hostPid: 60, spawned: true, spawnedBy: main.id })
    ).session;
    await c.call("session.unregister", { sessionId: main.id });
    const r = await c.rpc("message.send", text("lead", helper.id));
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect(r.error?.message).toContain("No session is the lead yet");
  });

  it("vacates the role when a background holder ends, with no automatic pass", async () => {
    const c = await h.authed();
    const a = (await register(c, { acp: true })).session;
    const b = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("session.unregister", { sessionId: a.id });
    const r = await c.rpc("message.send", text("orchestrator", b.id));
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect(await c.call("orchestrator.claim", { sessionId: b.id })).toEqual({
      orchestrator: b.id,
      previous: null,
    });
  });

  it("keeps the role with a window whose CLI ended its session, for a resume", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await c.call("session.unregister", { sessionId: a.id });
    const r = await c.call("message.send", text("orchestrator", b.id));
    expect(r.deliveredTo).toMatchObject({ id: a.id, presence: "offline" });
  });

  it("rejects a claim from an unknown or ended session", async () => {
    const c = await h.authed();
    expect(
      (await c.rpc("orchestrator.claim", { sessionId: "01J0000000000000000000000A" })).error?.code,
    ).toBe(RpcErrorCode.NotFound);
    const a = (await register(c, { acp: true })).session;
    await c.call("session.unregister", { sessionId: a.id });
    expect((await c.rpc("orchestrator.claim", { sessionId: a.id })).error?.code).toBe(
      RpcErrorCode.NotFound,
    );
  });
});

describe("preferred lead", () => {
  const save = (leadCli: string) =>
    writeFileSync(join(h.dir, "settings.json"), JSON.stringify({ leadCli }));

  it("makes a session of the saved CLI the lead when nobody leads, with the usual notice", async () => {
    save("codex");
    const c = await h.authed();
    const other = (await register(c)).session;
    expect(other.isOrchestrator).toBe(false);
    const a = (await register(c, { cli: "codex" })).session;
    expect(a.isOrchestrator).toBe(true);
    const inbox = await c.call("message.inbox", { sessionId: a.id });
    expect(bodyOf(inbox.messages[0]).event).toBe("orchestrator.granted");
  });

  it("leaves an online lead alone", async () => {
    save("codex");
    const c = await h.authed();
    const a = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    const b = (await register(c, { cli: "codex" })).session;
    expect(b.isOrchestrator).toBe(false);
    const list = (await c.call("session.list", {})).sessions;
    expect(list.find((s) => s.id === a.id)?.isOrchestrator).toBe(true);
  });

  it("does nothing for another CLI or with no saved choice, and reads the file at register time", async () => {
    const c = await h.authed();
    expect((await register(c, { cli: "codex" })).session.isOrchestrator).toBe(false);
    save("codex");
    expect((await register(c, { cli: "claude" })).session.isOrchestrator).toBe(false);
    const again = (await register(c, { cli: "codex" })).session;
    expect(again.isOrchestrator).toBe(true);
  });
});

describe("preferred lead outside the chosen tools", () => {
  it("does not lead when its tool is not among the chosen ones", async () => {
    writeFileSync(
      join(h.dir, "settings.json"),
      JSON.stringify({ leadCli: "codex", tools: ["claude"] }),
    );
    const c = await h.authed();
    expect((await register(c, { cli: "codex" })).session.isOrchestrator).toBe(false);
  });
});

describe("messages", () => {
  it("sends by name and by id, stamping sender name and cli", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha", cli: "codex" })).session;
    const b = (await register(c, { name: "beta" })).session;
    const byName = await c.call("message.send", text("beta", a.id, "hello", { urgent: true }));
    expect(byName.deliveredTo).toEqual({ id: b.id, name: "beta", presence: "here" });
    // No listener waits for beta, so the message waits for its next turn.
    expect(byName.delivery).toBe("next_turn");
    expect(byName.message).toMatchObject({
      from: a.id,
      to: "beta",
      kind: "text",
      urgent: true,
      fromName: "alpha",
      fromCli: "codex",
      createdAt: "2026-11-27T09:00:00.000Z",
    });
    const byId = await c.call("message.send", text(b.id, a.id, "again"));
    expect(byId.deliveredTo.id).toBe(b.id);
  });

  it("supports every message kind and replyTo", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    const t = await c.call("message.send", text(b.name, a.id));
    const handoff = await c.call("message.send", {
      sessionId: a.id,
      to: b.name,
      kind: "handoff",
      body: { goal: "g", state: "s", nextSteps: ["n"], filesTouched: ["f"] },
      replyTo: t.message.id,
    });
    expect(handoff.message.replyTo).toBe(t.message.id);
  });

  it("refuses client-sent system messages", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    const r = await c.rpc("message.send", {
      sessionId: a.id,
      to: b.name,
      kind: "system",
      body: { event: "x" },
    });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(r.error?.message).toContain("Conveno daemon");
    expect((await c.call("message.inbox", { sessionId: b.id })).messages).toEqual([]);
  });

  it("checks that replyTo exists", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    const first = await c.call("message.send", text(b.name, a.id));
    const ok = await c.call(
      "message.send",
      text(b.name, a.id, "again", { replyTo: first.message.id }),
    );
    expect(ok.message.replyTo).toBe(first.message.id);
    const bad = await c.rpc(
      "message.send",
      text(b.name, a.id, "x", { replyTo: "01HZZZZZZZZZZZZZZZZZZZZZZZ" }),
    );
    expect(bad.error?.code).toBe(RpcErrorCode.NotFound);
    expect(bad.error?.message).toContain("01HZZZZZZZZZZZZZZZZZZZZZZZ");
  });

  describe("a session on another computer that cannot be reached", () => {
    const stand = (u: unknown) =>
      h.daemon.testRelay.set({
        resolveRemote: () => undefined,
        unreachable: () => u as never,
        stop: () => undefined,
      });

    it("says the relay is down, naming the computer", async () => {
      const c = await h.authed();
      const a = (await register(c)).session;
      stand({ why: "relay_down", computer: "desktop" });
      const r = await c.rpc("message.send", text("desktop:api", a.id));
      expect(r.error?.code).toBe(RpcErrorCode.NotFound);
      expect(r.error?.message).toBe(
        "Can't reach desktop right now, so the message wasn't sent. Try again when it's back online.",
      );
      expect((r.error?.data as { reason?: string } | undefined)?.reason).toBe("relay_offline");
    });

    it("says the computer is offline when the relay is up", async () => {
      const c = await h.authed();
      const a = (await register(c)).session;
      stand({ why: "offline", computer: "desktop" });
      const r = await c.rpc("message.send", text("desktop:api", a.id));
      expect(r.error?.message).toBe("desktop is offline, so the message wasn't sent.");
      expect((r.error?.data as { reason?: string } | undefined)?.reason).toBe("computer_offline");
    });

    it("says no linked computer has that name", async () => {
      const c = await h.authed();
      const a = (await register(c)).session;
      stand({ why: "unknown", prefix: "laptop" });
      const r = await c.rpc("message.send", text("laptop:api", a.id));
      expect(r.error?.message).toBe(
        'No linked computer is named "laptop". Run list_sessions to see who is available.',
      );
      expect((r.error?.data as { reason?: string } | undefined)?.reason).toBe("no_such_device");
    });

    it("keeps the plain not-found error for a local name and for an online computer", async () => {
      const c = await h.authed();
      const a = (await register(c)).session;
      stand(undefined);
      for (const to of ["ghost", "desktop:api"]) {
        const r = await c.rpc("message.send", text(to, a.id));
        expect(r.error?.message).toBe(
          `No session named "${to}". Run list_sessions to see who is available.`,
        );
      }
    });

    it("does not touch a local session", async () => {
      const c = await h.authed();
      const a = (await register(c)).session;
      const b = (await register(c, { name: "beta" })).session;
      stand({ why: "relay_down", computer: "desktop" });
      const ok = await c.call("message.send", text("beta", a.id));
      expect(ok.deliveredTo.id).toBe(b.id);
    });
  });

  it("sends to a tool's name when one other live session runs it, else lists them", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const cx = (await register(c, { cli: "codex", name: "codex@api-1", hostPid: 7101 })).session;
    const ok = await c.call("message.send", text("Codex", a.id));
    expect(ok.deliveredTo.id).toBe(cx.id);
    // Itself does not count, and no other Claude Code window means the plain error.
    const none = await c.rpc("message.send", text("claude", a.id));
    expect(none.error?.message).toContain('No session named "claude"');
    await register(c, { name: "claude@b-2", hostPid: 7102 });
    await register(c, { name: "claude@c-3", hostPid: 7103 });
    const two = await c.rpc("message.send", text("claude code", a.id));
    expect(two.error?.message).toBe(
      "There are 2 Claude Code windows: claude@b-2, claude@c-3. Pick one.",
    );
  });

  it("gives unknown and ended recipients the documented errors, and keeps mail for offline ones", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c, { name: "beta", hostPid: 7001 })).session;
    const unknown = await c.rpc("message.send", text("ghost", a.id));
    expect(unknown.error?.code).toBe(RpcErrorCode.NotFound);
    expect(unknown.error?.message).toBe(
      'No session named "ghost". Run list_sessions to see who is available.',
    );
    // Its window closed: the message is kept for when it is resumed.
    h.dead.add(7001);
    h.daemon.sweep();
    const offline = await c.call("message.send", text("beta", a.id));
    expect(offline.deliveredTo).toEqual({ id: b.id, name: "beta", presence: "offline" });
    // A background helper that ended for good: refused.
    const w = (await register(c, { name: "worker", acp: true })).session;
    await c.call("session.unregister", { sessionId: w.id });
    const gone = await c.rpc("message.send", text("worker", a.id));
    expect(gone.error?.message).toBe(
      'Session "worker" has ended. Run list_sessions to see who is available.',
    );
    const byId = await c.rpc("message.send", text(w.id, a.id));
    expect(byId.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("refuses to send from an ended or unknown session", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c)).session;
    await c.call("session.unregister", { sessionId: a.id });
    expect((await c.rpc("message.send", text(b.name, a.id))).error?.code).toBe(
      RpcErrorCode.NotFound,
    );
    expect(
      (await c.rpc("message.send", text(b.name, "01J0000000000000000000000A"))).error?.code,
    ).toBe(RpcErrorCode.NotFound);
  });

  it("rejects an oversize text body", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const r = await c.rpc("message.send", text(a.name, a.id, "x".repeat(65_537)));
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
  });

  describe("deliver vs inbox", () => {
    let a: string;
    let b: string;
    let c: RawClient;
    beforeEach(async () => {
      c = await h.authed();
      a = (await register(c)).session.id;
      b = (await register(c)).session.id;
    });

    it("inbox returns messages in order, urgent first, and marks them read", async () => {
      await c.call("message.send", text(b, a, "one"));
      await c.call("message.send", text(b, a, "two", { urgent: true }));
      await c.call("message.send", text(b, a, "three"));
      const r = await c.call("message.inbox", { sessionId: b, limit: 2 });
      expect(r.messages.map((m) => bodyOf(m).text)).toEqual(["two", "one"]);
      expect(r.unreadCount).toBe(1);
      const rest = await c.call("message.inbox", { sessionId: b });
      expect(rest.messages.map((m) => bodyOf(m).text)).toEqual(["three"]);
      expect(rest.unreadCount).toBe(0);
      expect((await c.call("message.inbox", { sessionId: b })).messages).toEqual([]);
      const history = await c.call("message.inbox", { sessionId: b, unreadOnly: false });
      expect(history.messages).toHaveLength(3);
    });

    it("deliver returns undelivered messages once, urgent first, without marking them read", async () => {
      await c.call("message.send", text(b, a, "one"));
      await c.call("message.send", text(b, a, "two", { urgent: true }));
      await c.call("message.send", text(b, a, "three"));
      const d = await c.call("message.deliver", { sessionId: b, limit: 2 });
      expect(d.messages.map((m) => bodyOf(m).text)).toEqual(["two", "one"]);
      expect(d.remaining).toBe(1);
      const d2 = await c.call("message.deliver", { sessionId: b });
      expect(d2.messages.map((m) => bodyOf(m).text)).toEqual(["three"]);
      expect(d2.remaining).toBe(0);
      expect((await c.call("message.deliver", { sessionId: b })).messages).toEqual([]);
    });

    it("delivered messages are not unread: unreadOnly skips them, the full list still has them", async () => {
      await c.call("message.send", text(b, a, "one"));
      await c.call("message.deliver", { sessionId: b });
      const inbox = await c.call("message.inbox", { sessionId: b });
      expect(inbox.messages).toEqual([]);
      expect(inbox.unreadCount).toBe(0);
      const all = await c.call("message.inbox", { sessionId: b, unreadOnly: false });
      expect(all.messages.map((m) => bodyOf(m).text)).toEqual(["one"]);
    });

    it("returns every message of an oversize backlog over several calls, losing none", async () => {
      const total = 20;
      for (let i = 0; i < total; i++) {
        await c.call("message.send", text(b, a, `${i}`.padEnd(60_000, "x")));
      }
      const seen: string[] = [];
      let calls = 0;
      for (;;) {
        const r = await c.rpc("message.inbox", { sessionId: b, limit: 200 });
        expect(r.error).toBeUndefined();
        const batch = r.result?.messages ?? [];
        if (batch.length === 0) break;
        calls++;
        for (const m of batch) seen.push(String(bodyOf(m).text).slice(0, 2).trim());
        expect(r.result?.unreadCount).toBe(total - seen.length);
      }
      expect(calls).toBeGreaterThan(1);
      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
    });

    it("deliver caps its response by size and reports what remains", async () => {
      const total = 20;
      for (let i = 0; i < total; i++) {
        await c.call("message.send", text(b, a, `${i}`.padEnd(60_000, "x")));
      }
      let got = 0;
      let calls = 0;
      for (;;) {
        const r = await c.rpc("message.deliver", { sessionId: b, limit: 200 });
        expect(r.error).toBeUndefined();
        if ((r.result?.messages.length ?? 0) === 0) break;
        calls++;
        got += r.result?.messages.length ?? 0;
        expect(r.result?.remaining).toBe(total - got);
      }
      expect(calls).toBeGreaterThan(1);
      expect(got).toBe(total);
    });

    it("refuses a send when the recipient has 1000 unread messages", async () => {
      for (let i = 0; i < 1000; i++) await c.call("message.send", text(b, a, "x"));
      const r = await c.rpc("message.send", text(b, a, "one too many"));
      expect(r.error?.code).toBe(RpcErrorCode.LimitExceeded);
      expect(r.error?.message).toContain("too many unread messages");
      expect(r.error?.message).toContain((await c.call("session.list", {})).sessions[1]?.name);
      // Reading frees room.
      await c.call("message.inbox", { sessionId: b, limit: 200 });
      await c.call("message.send", text(b, a, "fits now"));
    }, 30_000);

    it("messages read through inbox are not delivered again", async () => {
      await c.call("message.send", text(b, a, "one"));
      await c.call("message.inbox", { sessionId: b });
      expect((await c.call("message.deliver", { sessionId: b })).messages).toEqual([]);
    });

    it("ack counts each message once and ignores unknown ids and other mailboxes", async () => {
      const m1 = (await c.call("message.send", text(b, a, "one"))).message.id;
      const m2 = (await c.call("message.send", text(b, a, "two"))).message.id;
      expect(
        await c.call("message.ack", { sessionId: b, ids: [m1, "01J0000000000000000000000A"] }),
      ).toEqual({ acked: 1 });
      expect(await c.call("message.ack", { sessionId: b, ids: [m1] })).toEqual({ acked: 0 });
      expect(await c.call("message.ack", { sessionId: a, ids: [m2] })).toEqual({ acked: 0 });
      const unread = await c.call("message.inbox", { sessionId: b });
      expect(unread.messages.map((m) => m.id)).toEqual([m2]);
      // An acked message is no longer unread and is not re-delivered.
      expect((await c.call("message.deliver", { sessionId: b })).messages).toEqual([]);
      const all = await c.call("message.inbox", { sessionId: b, unreadOnly: false });
      expect(all.messages).toHaveLength(2);
    });

    it("rejects an empty ack list and unknown sessions", async () => {
      expect((await c.rpc("message.ack", { sessionId: b, ids: [] })).error?.code).toBe(
        RpcErrorCode.InvalidParams,
      );
      expect(
        (await c.rpc("message.inbox", { sessionId: "01J0000000000000000000000A" })).error?.code,
      ).toBe(RpcErrorCode.NotFound);
      expect(
        (await c.rpc("message.deliver", { sessionId: "01J0000000000000000000000A" })).error?.code,
      ).toBe(RpcErrorCode.NotFound);
    });
  });
});

describe("events", () => {
  it("sends session, orchestrator and message notifications to subscribers", async () => {
    const watcher = await h.authed();
    const actor = await h.authed();
    const w = (await register(watcher)).session;
    const sub = await watcher.call("events.subscribe", { sessionId: w.id });
    expect(sub.subscribed).toEqual([
      "message.received",
      "session.updated",
      "orchestrator.changed",
      "needs.answered",
      "message.state",
    ]);
    const x = (await register(actor)).session;
    await actor.call("message.send", text(w.name, x.id, "ping"));
    await actor.call("orchestrator.claim", { sessionId: x.id });
    await actor.call("session.rename", { sessionId: x.id, name: "renamed" });
    await actor.call("session.unregister", { sessionId: x.id });
    // registered, message, orchestrator granted msg to x (not w), changed, updated(x), updated(rename), unregistered...
    await watcher.waitForEvents(6);
    const evs = watcher.events;
    expect(evs[0]).toMatchObject({ event: "session.updated", data: { change: "registered" } });
    expect(evs[1]).toMatchObject({
      event: "message.received",
      data: { message: { body: { text: "ping" } } },
    });
    const names = evs.map((e) => e.event);
    expect(names).toContain("orchestrator.changed");
    expect(evs.some((e) => e.event === "session.updated" && e.data.change === "unregistered")).toBe(
      true,
    );
    // The orchestrator.granted system message went to x, not to the watcher.
    expect(
      evs.some((e) => e.event === "message.received" && e.data.message.kind === "system"),
    ).toBe(false);
  });

  it("honours topics and delivers a message only to its recipient's subscription", async () => {
    const a = await h.authed();
    const b = await h.authed();
    const sa = (await register(a)).session;
    const sb = (await register(b)).session;
    await a.call("events.subscribe", { sessionId: sa.id, topics: ["message.received"] });
    await b.call("events.subscribe", { sessionId: sb.id, topics: ["message.received"] });
    await a.call("message.send", text(sb.name, sa.id, "to b"));
    await b.waitForEvents(1);
    expect(b.events).toHaveLength(1);
    expect(a.events).toEqual([]);
    await a.call("session.setStatus", { sessionId: sa.id, status: "busy" });
    expect(a.events).toEqual([]);
  });

  it("stops notifying a closed connection and survives it", async () => {
    const a = await h.authed();
    const s = (await register(a)).session;
    await a.call("events.subscribe", { sessionId: s.id });
    a.close();
    await a.waitClosed();
    const b = await h.authed();
    await register(b);
    expect((await b.call("session.list", {})).sessions).toHaveLength(2);
  });

  it("rejects subscribing for an unknown session", async () => {
    const c = await h.authed();
    const r = await c.rpc("events.subscribe", { sessionId: "01J0000000000000000000000A" });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
  });
});

describe("concurrent clients", () => {
  it("keeps names unique and loses no messages with many clients at once", async () => {
    const n = 12;
    const clients = await Promise.all(Array.from({ length: n }, () => h.authed()));
    const sessions = await Promise.all(
      clients.map((c) => register(c, { cwd: join(tmpdir(), "shared") })),
    );
    const names = sessions.map((s) => s.session.name);
    expect(new Set(names).size).toBe(n);
    const target = sessions[0]?.session.id as string;
    await Promise.all(
      clients.map((c, i) =>
        Promise.all(
          Array.from({ length: 5 }, (_, k) =>
            c.call("message.send", text(target, sessions[i]?.session.id as string, `m${i}-${k}`)),
          ),
        ),
      ),
    );
    const inbox = await (clients[0] as RawClient).call("message.inbox", {
      sessionId: target,
      limit: 200,
    });
    expect(inbox.messages).toHaveLength(n * 5);
    expect(new Set(inbox.messages.map((m) => m.id)).size).toBe(n * 5);
  });
});

describe("liveness", () => {
  it("marks a session away 45 s after its last heartbeat, and changes nothing else", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    h.clock.ms += 44_000;
    h.daemon.sweep();
    expect((await c.call("session.list", {})).sessions[0]?.awaySince).toBeUndefined();
    h.clock.ms += 1_000;
    h.daemon.sweep();
    const [away] = (await c.call("session.list", {})).sessions;
    expect(away?.id).toBe(session.id);
    expect(away?.awaySince).toBeDefined();
    expect(away?.status).toBe("idle");
    // A heartbeat brings it back.
    expect((await c.call("session.heartbeat", { sessionId: session.id })).lastSeenAt).toBeDefined();
    expect((await c.call("session.list", {})).sessions[0]?.awaySince).toBeUndefined();
  });

  it("closes a session away for 10 minutes while its host lives, and keeps it", async () => {
    const c = await h.authed();
    const { session } = await register(c, { hostPid: 5100 });
    h.clock.ms += 45_000;
    h.daemon.sweep();
    h.clock.ms += 10 * 60_000;
    h.daemon.sweep();
    expect((await c.call("session.list", {})).sessions).toHaveLength(0);
    const all = (await c.call("session.list", { includeOffline: true })).sessions;
    expect(all.map((s) => [s.id, s.status])).toEqual([[session.id, "offline"]]);
    // Its host still runs, so a heartbeat brings it back with the same id.
    await c.call("session.heartbeat", { sessionId: session.id });
    expect((await c.call("session.list", {})).sessions.map((s) => s.id)).toEqual([session.id]);
  });

  it("heartbeats keep a session online", async () => {
    const c = await h.authed();
    const { session } = await register(c);
    for (let i = 0; i < 6; i++) {
      h.clock.ms += 15_000;
      await c.call("session.heartbeat", { sessionId: session.id });
      h.daemon.sweep();
    }
    expect((await c.call("session.list", {})).sessions).toHaveLength(1);
  });

  it("marks a session offline as soon as its host pid dies", async () => {
    const c = await h.authed();
    await register(c, { hostPid: 5001 });
    const other = await register(c, { hostPid: 5002 });
    h.dead.add(5001);
    h.clock.ms += 1_000;
    h.daemon.sweep();
    const online = (await c.call("session.list", {})).sessions;
    expect(online.map((s) => s.id)).toEqual([other.session.id]);
  });

  it("keeps the lead with a closed session and queues messages for it", async () => {
    const c = await h.authed();
    const a = (await register(c, { hostPid: 5001 })).session;
    const b = (await register(c)).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    h.dead.add(5001);
    h.daemon.sweep();
    const queued = await c.call("message.send", text("orchestrator", b.id));
    expect(queued.deliveredTo).toMatchObject({ id: a.id, presence: "offline" });
    // A new window in its folder is the lead's session again, name and role kept.
    const again = await register(c, { hostPid: 5003 });
    expect(again.session.id).toBe(a.id);
    expect(again.session.isOrchestrator).toBe(true);
    const byId = await c.call("message.send", text(a.id, b.id));
    expect(byId.deliveredTo.id).toBe(a.id);
  });

  it("emits session.updated offline and no lead change when the lead's host dies", async () => {
    const w = await h.authed();
    const ws = (await register(w)).session;
    await w.call("events.subscribe", { sessionId: ws.id });
    const c = await h.authed();
    const a = (await register(c, { hostPid: 5001 })).session;
    await c.call("orchestrator.claim", { sessionId: a.id });
    await w.call("session.list", {});
    const before = w.events.length;
    h.dead.add(5001);
    h.daemon.sweep();
    await w.waitForEvents(before + 1);
    await w.call("session.list", {});
    const tail = w.events.slice(before);
    expect(tail.map((e) => e.event)).toEqual(["session.updated"]);
  });

  it("brings an away session back on heartbeat, renaming it if its name was taken", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha", hostPid: 5001 })).session;
    h.clock.ms += 45_000;
    h.daemon.sweep();
    h.clock.ms += 10 * 60_000;
    h.daemon.sweep();
    expect((await c.call("session.list", {})).sessions).toHaveLength(0);
    await register(c, { name: "alpha" });
    await c.call("session.heartbeat", { sessionId: a.id });
    const back = (await c.call("session.list", {})).sessions.find((s) => s.id === a.id);
    expect(back?.name).not.toBe("alpha");
  });

  it("refuses to revive a session whose host died", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha", hostPid: 5001 })).session;
    h.dead.add(5001);
    h.daemon.sweep();
    const r = await c.rpc("session.heartbeat", { sessionId: a.id });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
    expect((r.error?.data as { reason?: string } | undefined)?.reason).toBe("session_offline");
  });

  it("keeps a closed session without mail for 24 hours, then removes it", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    const b = (await register(c, { name: "keeper" })).session;
    const d = (await register(c, { name: "gone", hostPid: 5200 })).session;
    await c.call("message.send", text("keeper", a.id, "to keeper"));
    h.dead.add(5200);
    h.daemon.sweep();
    h.clock.ms += KEEP_WITHOUT_MAIL_MS - 1_000;
    await c.call("session.heartbeat", { sessionId: a.id });
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    expect((await c.rpc("message.inbox", { sessionId: d.id })).error).toBeUndefined();
    h.clock.ms += 2_000;
    await c.call("session.heartbeat", { sessionId: a.id });
    await c.call("session.heartbeat", { sessionId: b.id });
    h.daemon.sweep();
    const names = (await c.call("session.list", { includeOffline: true })).sessions.map(
      (s) => s.name,
    );
    expect(names).not.toContain("gone");
    expect(names).toContain("keeper");
    const mine = await c.call("message.inbox", { sessionId: b.id });
    expect(mine.messages.map((m) => bodyOf(m).text)).toEqual(["to keeper"]);
    expect((await c.rpc("session.heartbeat", { sessionId: d.id })).error?.code).toBe(
      RpcErrorCode.NotFound,
    );
  });

  it("the real sweep timer runs on its interval", async () => {
    await h.stop();
    h = await startHarness({ sweepIntervalMs: 20 });
    const c = await h.authed();
    await register(c, { hostPid: 6001 });
    h.dead.add(6001);
    await new Promise((r) => setTimeout(r, 120));
    expect((await c.call("session.list", {})).sessions).toHaveLength(0);
  });
});

describe("idle exit", () => {
  it("shuts down after idleExitMs with no online sessions and calls onIdleExit", async () => {
    await h.stop();
    let exited = 0;
    h = await startHarness({ idleExitMs: 600_000, onIdleExit: () => exited++ });
    const c = await h.authed();
    const { session } = await register(c);
    h.clock.ms += 599_000;
    await c.call("session.heartbeat", { sessionId: session.id });
    h.daemon.sweep();
    expect(exited).toBe(0);
    await c.call("session.unregister", { sessionId: session.id });
    h.clock.ms += 30_000;
    h.daemon.sweep();
    expect(exited).toBe(0);
    h.clock.ms += 600_000;
    h.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect(exited).toBe(1);
    await expect(RawClient.connect(h.socketPath)).rejects.toThrow();
  });

  it("does not exit while the app is connected, and does once it closes", async () => {
    await h.stop();
    let exited = 0;
    h = await startHarness({ idleExitMs: 60_000, onIdleExit: () => exited++ });
    // The app follows every event; a short command does not subscribe.
    const app = await h.authed();
    await app.call("events.subscribe", {});
    const command = await h.authed();
    await command.call("session.list", {});
    for (let i = 0; i < 3; i++) {
      h.clock.ms += 61_000;
      h.daemon.sweep();
    }
    expect(exited).toBe(0);
    app.close();
    await new Promise((r) => setTimeout(r, 50));
    h.clock.ms += 61_000;
    h.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect(exited).toBe(1);
  });

  it("does not exit while a session is online", async () => {
    await h.stop();
    let exited = 0;
    h = await startHarness({ idleExitMs: 1_000, onIdleExit: () => exited++ });
    const c = await h.authed();
    const { session } = await register(c);
    for (let i = 0; i < 5; i++) {
      h.clock.ms += 15_000;
      await c.call("session.heartbeat", { sessionId: session.id });
      h.daemon.sweep();
    }
    expect(exited).toBe(0);
  });
});

describe("persistence", () => {
  it("keeps sessions, messages, mailbox state, orchestrator and device id across a restart", async () => {
    const c = await h.authed();
    const a = (await register(c, { name: "alpha" })).session;
    const b = (await register(c, { name: "beta" })).session;
    await c.call("orchestrator.claim", { sessionId: b.id });
    await c.call("message.send", text("beta", a.id, "read me"));
    await c.call("message.send", text("beta", a.id, "inject me"));
    await c.call("message.send", text("beta", a.id, "leave me"));
    const inboxBefore = await c.call("message.inbox", { sessionId: b.id, limit: 1 });
    expect(inboxBefore.messages).toHaveLength(1);
    await c.call("message.deliver", { sessionId: b.id, limit: 1 });
    const deviceId = a.deviceId;

    await h.restart();
    const d = await h.authed();
    const sessions = (await d.call("session.list", {})).sessions;
    expect(sessions.map((s) => [s.name, s.isOrchestrator])).toEqual([
      ["alpha", false],
      ["beta", true],
    ]);
    expect(sessions[0]?.deviceId).toBe(deviceId);
    const rest = await d.call("message.inbox", { sessionId: b.id });
    // "read me" was delivered by the hook, so it is no longer unread.
    expect(rest.messages.map((m) => bodyOf(m).text)).toEqual(["inject me", "leave me"]);
    const all = await d.call("message.inbox", { sessionId: b.id, unreadOnly: false });
    expect(all.messages).toHaveLength(4);
    // Messages still route to the persisted holder, and new messages queue after a restart.
    const sent = await d.call("message.send", text("orchestrator", a.id, "after"));
    expect(sent.deliveredTo.id).toBe(b.id);
  });

  it("gives sessions a full liveness window after a restart", async () => {
    const c = await h.authed();
    const a = (await register(c)).session;
    h.clock.ms += 600_000;
    await h.restart();
    h.clock.ms += 20_000;
    h.daemon.sweep();
    const d = await h.authed();
    expect((await d.call("session.list", {})).sessions).toHaveLength(1);
    await d.call("session.heartbeat", { sessionId: a.id });
    h.clock.ms += 60_000;
    h.daemon.sweep();
    expect((await d.call("session.list", {})).sessions[0]?.awaySince).toBeDefined();
  });

  it("applies migrations once and survives reopening the database", async () => {
    await h.restart();
    await h.restart();
    const c = await h.authed();
    expect((await register(c)).session.name).toMatch(/^claude@/);
  });
});

describe("single instance and stale files", () => {
  it("refuses a second daemon on the same data directory", async () => {
    await expect(
      startDaemon({ dataDir: h.dir, socketPath: h.socketPath, sweepIntervalMs: 3_600_000 }),
    ).rejects.toBeInstanceOf(DaemonAlreadyRunningError);
    // The first daemon is untouched.
    const c = await h.authed();
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it("replaces a lock file whose process is gone", async () => {
    await h.restart();
    h.clients.splice(0);
    await h.daemon.close();
    writeFileSync(join(h.dir, "daemon.lock"), JSON.stringify({ pid: 2147483646 }));
    h.daemon = await startDaemon({
      dataDir: h.dir,
      socketPath: h.socketPath,
      sweepIntervalMs: 3_600_000,
    });
    const c = await h.authed();
    expect((await c.call("session.list", {})).sessions).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "probes the socket recorded in the lock, not the new daemon's own",
    async () => {
      // The running daemon wrote its socket path into the lock.
      const lock = join(h.dir, "daemon.lock");
      expect(JSON.parse(readFileSync(lock, "utf8"))).toEqual({
        pid: process.pid,
        socketPath: h.socketPath,
      });
      // Make the lock old enough that only the socket probe can keep it alive.
      const old = new Date(Date.now() - 60_000);
      utimesSync(lock, old, old);
      await expect(
        startDaemon({
          dataDir: h.dir,
          socketPath: join(h.dir, "other.sock"),
          sweepIntervalMs: 3_600_000,
        }),
      ).rejects.toBeInstanceOf(DaemonAlreadyRunningError);
      const c = await h.authed();
      expect((await c.call("session.list", {})).sessions).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")("refuses a socket path that is too long", async () => {
    await expect(
      startDaemon({
        dataDir: h.dir,
        socketPath: join(h.dir, `${"x".repeat(120)}.sock`),
        sweepIntervalMs: 3_600_000,
      }),
    ).rejects.toThrow(/too long.*XDG_RUNTIME_DIR/);
  });

  it("removes the lock file on close", async () => {
    await h.daemon.close();
    expect(() => statSync(join(h.dir, "daemon.lock"))).toThrow();
    h.daemon = await startDaemon({
      dataDir: h.dir,
      socketPath: h.socketPath,
      sweepIntervalMs: 3_600_000,
    });
  });

  it.skipIf(process.platform === "win32")(
    "removes a stale socket file and refuses to touch a live one",
    async () => {
      await h.daemon.close();
      // A leftover file at the socket path with nobody listening.
      const stale = join(h.dir, "stale.sock");
      writeFileSync(stale, "");
      const d = await startDaemon({
        dataDir: h.dir,
        socketPath: stale,
        sweepIntervalMs: 3_600_000,
      });
      const c = await RawClient.connect(stale);
      c.close();
      await d.close();

      // A live listener on the path: the daemon must not delete it or start.
      const live = join(h.dir, "live.sock");
      const holder = createServer();
      await new Promise<void>((r) => holder.listen(live, () => r()));
      await expect(
        startDaemon({ dataDir: h.dir, socketPath: live, sweepIntervalMs: 3_600_000 }),
      ).rejects.toBeInstanceOf(DaemonAlreadyRunningError);
      const probe = await RawClient.connect(live);
      probe.close();
      await new Promise<void>((r) => holder.close(() => r()));

      h.daemon = await startDaemon({
        dataDir: h.dir,
        socketPath: h.socketPath,
        sweepIntervalMs: 3_600_000,
      });
    },
  );

  it.skipIf(process.platform === "win32")("creates the socket with mode 0600", () => {
    expect(statSync(h.socketPath).mode & 0o777).toBe(0o600);
  });

  it("closes cleanly with connected clients and can be closed twice", async () => {
    await h.authed();
    await h.daemon.close();
    await h.daemon.close();
    h.daemon = await startDaemon({
      dataDir: h.dir,
      socketPath: h.socketPath,
      sweepIntervalMs: 3_600_000,
    });
  });
});

describe("daemon.shutdown", () => {
  it("needs the handshake like every other method", async () => {
    const c = await h.client();
    expect((await c.rpc("daemon.shutdown", {})).error?.code).toBe(RpcErrorCode.Unauthorized);
    // The daemon is still up.
    expect((await (await h.authed()).call("session.list", {})).sessions).toEqual([]);
  });

  it("replies ok, stops listening, closes the store, removes socket and lock, then calls onShutdown", async () => {
    await h.stop();
    let shutdowns = 0;
    h = await startHarness({ onShutdown: () => shutdowns++ });
    const lock = join(h.dir, "daemon.lock");
    const other = await h.authed();
    const c = await h.authed();
    const a = (await register(c, { name: "alpha" })).session;
    expect(statSync(lock).isFile()).toBe(true);
    if (process.platform !== "win32") expect(statSync(h.socketPath).isSocket()).toBe(true);

    // The reply arrives before the connection is torn down.
    const reply = await c.rpc("daemon.shutdown");
    expect(reply.result).toEqual({ ok: true });
    await c.waitClosed();
    await other.waitClosed();
    await vi.waitFor(() => expect(shutdowns).toBe(1));

    await expect(RawClient.connect(h.socketPath)).rejects.toThrow();
    expect(() => statSync(lock)).toThrow();
    if (process.platform !== "win32") expect(() => statSync(h.socketPath)).toThrow();

    // The store was closed cleanly: a new daemon takes the lock and sees the same session.
    await h.restart();
    const again = await h.authed();
    const names = (await again.call("session.list", {})).sessions.map((s) => s.name);
    expect(names).toEqual([a.name]);
  });

  it("calls onShutdown, not onIdleExit", async () => {
    await h.stop();
    let idle = 0;
    let down = 0;
    h = await startHarness({ onIdleExit: () => idle++, onShutdown: () => down++ });
    const c = await h.authed();
    await c.rpc("daemon.shutdown");
    await vi.waitFor(() => expect(down).toBe(1));
    expect(idle).toBe(0);
  });
});

describe("store migrations", () => {
  it("keeps host_pid and adds a one-entry hostPids chain from it", () => {
    const dir = mkdtempSync(join(tmpdir(), "convenod-mig-"));
    const path = join(dir, "conveno.db");
    try {
      const old = new DatabaseSync(path);
      old.exec(MIGRATIONS[0]?.sql ?? "");
      old.exec("CREATE TABLE migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      old.prepare("INSERT INTO migrations (name, applied_at) VALUES ('001_initial', 'then')").run();
      old
        .prepare(
          `INSERT INTO sessions (id, name, cli, device_id, cwd, host_pid, status, delivery_tier, spawn_depth, started_at, last_seen_at)
           VALUES ('S1', 'old', 'claude', 'D1', '/w', 4321, 'idle', 'next_turn', 0, 't', 't'),
                  ('S2', 'none', 'claude', 'D1', '/w', NULL, 'idle', 'next_turn', 0, 't', 't')`,
        )
        .run();
      old.close();

      const store = new Store(path);
      const rows = store.allSessions();
      expect(rows.find((r) => r.name === "old")).toMatchObject({ hostPid: 4321, hostPids: [4321] });
      expect(rows.find((r) => r.name === "none")?.hostPids).toBeUndefined();
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("upgrades a 0.1.1 database (001 and 002) through every later migration", () => {
    const dir = mkdtempSync(join(tmpdir(), "convenod-mig-"));
    const path = join(dir, "conveno.db");
    try {
      const old = new DatabaseSync(path);
      old.exec("CREATE TABLE migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const m of MIGRATIONS.slice(0, 2)) {
        old.exec(m.sql);
        old.prepare("INSERT INTO migrations (name, applied_at) VALUES (?, 'then')").run(m.name);
      }
      old
        .prepare(
          `INSERT INTO sessions (id, name, cli, device_id, cwd, host_pid, host_pids, status, delivery_tier, spawn_depth, started_at, last_seen_at)
           VALUES ('S1', 'old', 'claude', 'D1', '/w', 4321, '[4321]', 'idle', 'next_turn', 0, 't', 't')`,
        )
        .run();
      old.prepare("INSERT INTO messages (id, json) VALUES ('M1', '{}')").run();
      old
        .prepare(
          "INSERT INTO mailbox (session_id, message_id, state, queued_at) VALUES ('S1', 'M1', 'queued', 't')",
        )
        .run();
      old.close();

      const store = new Store(path);
      expect(store.migrationNames()).toEqual(MIGRATIONS.map((m) => m.name));
      expect(store.migrationNames().slice(2)).toEqual([
        "003_spawned",
        "004_auto_mode",
        "005_peek_metadata",
        "006_cleanup",
        "007_native_id",
        "008_variant",
        "009_delivery_outcome",
        "010_lead_identity",
        "011_open_tasks",
      ]);
      expect(store.getSession("S1")).toMatchObject({
        hostPids: [4321],
        autoRuns: [],
        turnHops: 0,
      });
      expect(store.getSession("S1")?.spawned ?? false).toBe(false);
      // The cleanup dropped the ticket tables and the columns only the removed features used.
      const raw0 = new DatabaseSync(path);
      const cols = raw0
        .prepare("SELECT name FROM pragma_table_info('sessions')")
        .all()
        .map((r) => (r as { name: string }).name);
      expect(cols).not.toContain("auto");
      expect(cols).not.toContain("peekable");
      expect(raw0.prepare("SELECT name FROM sqlite_master WHERE name = 'tickets'").all()).toEqual(
        [],
      );
      raw0.close();
      store.close();
      // Reopening applies nothing twice; the queued entry kept its row and got 0 hops.
      const again = new Store(path);
      expect(again.migrationNames()).toEqual(MIGRATIONS.map((m) => m.name));
      again.close();
      const raw = new DatabaseSync(path);
      expect(raw.prepare("SELECT message_id, state, hops FROM mailbox").all()).toEqual([
        { message_id: "M1", state: "queued", hops: 0 },
      ]);
      raw.close();
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
});
