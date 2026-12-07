import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE_INBOX_FOLDER,
  CLAUDE_INBOX_MIN_VERSION,
  type ClaudeInboxCheck,
  claudeInboundSetting,
  claudeInboxNote,
  claudeInboxTarget,
  claudeManagedSettingsPath,
  claudeUserSettingsPath,
  type InboxStat,
  inboundDelivers,
  postToClaudeInbox,
} from "./claude-inbox.js";

const TOKEN = "0123456789abcdef0123456789abcdef";
const SOCK = "/run/user/1000/claude/inbox.sock";
const DIR = "/run/user/1000/claude";
const UID = 1000;

const stat = (
  o: Partial<{ uid: number; mode: number; kind: "socket" | "dir" | "link" | "file" }>,
) =>
  ({
    uid: o.uid ?? UID,
    mode: o.mode ?? 0o700,
    isSocket: () => o.kind === "socket",
    isDirectory: () => o.kind === "dir",
    isSymbolicLink: () => o.kind === "link",
  }) satisfies InboxStat;

/** A file system of two entries: the socket and its folder. */
const fsOf =
  (sock: Partial<Parameters<typeof stat>[0]> = {}, dir: Partial<Parameters<typeof stat>[0]> = {}) =>
  (p: string): InboxStat => {
    if (p === SOCK) return stat({ kind: "socket", ...sock });
    if (p === DIR) return stat({ kind: "dir", ...dir });
    throw new Error("ENOENT");
  };

const check = (
  over: Partial<Parameters<typeof claudeInboxTarget>[0]> = {},
  env: Record<string, string | undefined> = {
    CLAUDE_CODE_MESSAGING_SOCKET: SOCK,
    CLAUDE_CODE_MESSAGING_TOKEN: TOKEN,
  },
): ClaudeInboxCheck =>
  claudeInboxTarget({ env, platform: "linux", uid: UID, lstat: fsOf(), ...over });

const reason = (c: ClaudeInboxCheck): string => (c.ok ? "" : c.reason);

describe("claudeInboxTarget", () => {
  it("accepts an own socket in an own, private folder, with the token", () => {
    expect(check()).toEqual({ ok: true, target: { path: SOCK, token: TOKEN } });
  });

  it("does not need a token on Unix and drops a malformed one", () => {
    expect(check({}, { CLAUDE_CODE_MESSAGING_SOCKET: SOCK })).toEqual({
      ok: true,
      target: { path: SOCK },
    });
    expect(
      check({}, { CLAUDE_CODE_MESSAGING_SOCKET: SOCK, CLAUDE_CODE_MESSAGING_TOKEN: "a b\n{}" }),
    ).toEqual({ ok: true, target: { path: SOCK } });
    expect(
      check({}, { CLAUDE_CODE_MESSAGING_SOCKET: SOCK, CLAUDE_CODE_MESSAGING_TOKEN: "short" }),
    ).toEqual({ ok: true, target: { path: SOCK } });
  });

  it("rejects a missing or blank socket variable", () => {
    expect(reason(check({}, {}))).toMatch(/did not give this session an inbox/);
    expect(reason(check({}, { CLAUDE_CODE_MESSAGING_SOCKET: "  " }))).toMatch(/inbox/);
  });

  it("rejects a version below the minimum, accepts the minimum and unknown versions", () => {
    expect(reason(check({ version: "2.1.330" }))).toBe(
      `Claude Code 2.1.330 is older than ${CLAUDE_INBOX_MIN_VERSION}`,
    );
    expect(check({ version: CLAUDE_INBOX_MIN_VERSION }).ok).toBe(true);
    expect(check({ version: "2.2.0" }).ok).toBe(true);
    expect(check({ version: "not-a-version" }).ok).toBe(true);
    expect(check({}).ok).toBe(true);
  });

  it("rejects a relative path", () => {
    expect(reason(check({}, { CLAUDE_CODE_MESSAGING_SOCKET: "inbox.sock" }))).toMatch(
      /not absolute/,
    );
  });

  it("rejects a symlink, a plain file and a missing socket", () => {
    expect(reason(check({ lstat: fsOf({ kind: "link" }) }))).toMatch(/not a socket/);
    expect(reason(check({ lstat: fsOf({ kind: "file" }) }))).toMatch(/not a socket/);
    expect(
      reason(
        check({
          lstat: () => {
            throw new Error("ENOENT");
          },
        }),
      ),
    ).toMatch(/missing/);
  });

  it("rejects a socket owned by someone else", () => {
    expect(reason(check({ lstat: fsOf({ uid: 0 }) }))).toMatch(/another user/);
  });

  it("rejects a folder that is a symlink, owned by someone else or writable by others", () => {
    expect(reason(check({ lstat: fsOf({}, { kind: "link" }) }))).toMatch(/plain folder/);
    expect(reason(check({ lstat: fsOf({}, { kind: "file" }) }))).toMatch(/plain folder/);
    expect(reason(check({ lstat: fsOf({}, { uid: 0 }) }))).toMatch(/folder belongs to another/);
    expect(reason(check({ lstat: fsOf({}, { mode: 0o770 }) }))).toMatch(/can write/);
    expect(reason(check({ lstat: fsOf({}, { mode: 0o707 }) }))).toMatch(/can write/);
    expect(check({ lstat: fsOf({}, { mode: 0o755 }) }).ok).toBe(true);
  });

  describe("Windows", () => {
    const pipe = "\\\\.\\pipe\\claude-code-1234";
    const win = (env: Record<string, string | undefined>) =>
      claudeInboxTarget({ env, platform: "win32" });

    it("accepts a local pipe with a token without touching the file system", () => {
      expect(
        win({ CLAUDE_CODE_MESSAGING_SOCKET: pipe, CLAUDE_CODE_MESSAGING_TOKEN: TOKEN }),
      ).toEqual({ ok: true, target: { path: pipe, token: TOKEN } });
    });

    it("rejects a pipe on another computer and a path that is not a pipe", () => {
      for (const p of ["\\\\host\\pipe\\x", "C:\\x\\inbox", "/tmp/x.sock"]) {
        expect(
          reason(win({ CLAUDE_CODE_MESSAGING_SOCKET: p, CLAUDE_CODE_MESSAGING_TOKEN: TOKEN })),
        ).toMatch(/not a local pipe/);
      }
    });

    it("needs a well-formed token", () => {
      expect(reason(win({ CLAUDE_CODE_MESSAGING_SOCKET: pipe }))).toMatch(/inbox key/);
      expect(
        reason(win({ CLAUDE_CODE_MESSAGING_SOCKET: pipe, CLAUDE_CODE_MESSAGING_TOKEN: "no" })),
      ).toMatch(/inbox key/);
    });
  });
});

describe.skipIf(process.platform === "win32")("postToClaudeInbox", () => {
  let dir: string;
  let server: Server | undefined;
  let sockPath: string;
  const conns = new Set<Socket>();
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cvn-inbox-"));
    sockPath = join(dir, "i.sock");
  });
  afterEach(async () => {
    for (const c of conns) c.destroy();
    conns.clear();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  /** A server that records what each connection sent until it ends. */
  const listen = async (onConn?: (s: Socket) => void) => {
    const received: string[] = [];
    server = createServer((s) => {
      let buf = "";
      conns.add(s);
      s.setEncoding("utf8");
      s.on("data", (d: string) => {
        buf += d;
      });
      s.on("end", () => received.push(buf));
      s.on("error", () => undefined);
      onConn?.(s);
    });
    await new Promise<void>((r) => server?.listen(sockPath, r));
    return received;
  };

  it("writes the auth line, then the user message, newline-terminated", async () => {
    const received = await listen((s) => s.on("end", () => s.end()));
    const ok = await postToClaudeInbox({ path: sockPath, token: TOKEN }, 'hello "there"\nline 2', {
      msgId: "m1",
    });
    expect(ok).toBe(true);
    expect(received).toEqual([
      `${JSON.stringify({ type: "auth", token: TOKEN })}\n${JSON.stringify({
        type: "user",
        message: { role: "user", content: 'hello "there"\nline 2' },
        msg_id: "m1",
      })}\n`,
    ]);
    const lines = (received[0] ?? "").split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("");
  });

  it("sends only the message when there is no token", async () => {
    const received = await listen((s) => s.on("end", () => s.end()));
    expect(await postToClaudeInbox({ path: sockPath }, "hi", { msgId: "m2" })).toBe(true);
    expect(received).toEqual([
      `${JSON.stringify({ type: "user", message: { role: "user", content: "hi" }, msg_id: "m2" })}\n`,
    ]);
  });

  it("is false when nothing listens on the socket", async () => {
    expect(await postToClaudeInbox({ path: sockPath }, "hi", { msgId: "m3" })).toBe(false);
  });

  it("is false when the server never closes its side", async () => {
    // Never ends: after our `end`, the socket stays half-open.
    await listen((s) => {
      s.allowHalfOpen = true;
    });
    const t0 = Date.now();
    const ok = await postToClaudeInbox({ path: sockPath }, "hi", { msgId: "m4", timeoutMs: 150 });
    expect(ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("is false when the server resets the connection and when connect throws", async () => {
    await listen((s) => s.destroy());
    expect(await postToClaudeInbox({ path: sockPath }, "x", { msgId: "m5" })).toBe(false);
    const ok = await postToClaudeInbox({ path: sockPath }, "x", {
      msgId: "m6",
      connect: () => {
        throw new Error("boom");
      },
    });
    expect(ok).toBe(false);
  });
});

describe("claudeInboundSetting", () => {
  const home = "/home/u";
  const cwd = "/work/proj";
  const managed = claudeManagedSettingsPath("linux");
  const user = join(home, ".claude", "settings.json");
  const project = join(cwd, ".claude", "settings.json");
  const local = join(cwd, ".claude", "settings.local.json");

  const setting = (
    files: Record<string, string>,
    over: Partial<Parameters<typeof claudeInboundSetting>[0]> = {},
  ) =>
    claudeInboundSetting({
      platform: "linux",
      home,
      env: {},
      cwd,
      read: (p) => files[p],
      ...over,
    });
  const val = (v: unknown) => JSON.stringify({ crossSessionInbound: v });

  it("has no value without files, with unreadable JSON or an unrelated key", () => {
    expect(setting({})).toEqual({});
    expect(setting({ [user]: "{nope" })).toEqual({});
    expect(setting({ [user]: JSON.stringify({ theme: "dark" }) })).toEqual({});
    expect(setting({ [user]: "null" })).toEqual({});
  });

  it("reads the user settings, from CLAUDE_CONFIG_DIR when set", () => {
    expect(setting({ [user]: val("accept") })).toEqual({ value: "accept", source: user });
    const alt = join("/cfg", "settings.json");
    expect(claudeUserSettingsPath({ home, env: { CLAUDE_CONFIG_DIR: "/cfg" } })).toBe(alt);
    expect(
      setting(
        { [alt]: val("hold"), [user]: val("accept") },
        { env: { CLAUDE_CONFIG_DIR: "/cfg" } },
      ),
    ).toEqual({ value: "hold", source: alt });
  });

  it("lets managed settings win over user settings, even when looser", () => {
    expect(setting({ [managed]: val("accept"), [user]: val("refuse") })).toEqual({
      value: "accept",
      source: managed,
    });
  });

  it("applies a stricter project or local value, never a looser one", () => {
    expect(setting({ [user]: val("accept"), [project]: val("hold") })).toEqual({
      value: "hold",
      source: project,
    });
    expect(setting({ [project]: val("hold"), [local]: val("refuse") })).toEqual({
      value: "refuse",
      source: local,
    });
    expect(setting({ [user]: val("hold"), [project]: val("accept") })).toEqual({
      value: "hold",
      source: user,
    });
    expect(setting({ [project]: val("accept") })).toEqual({});
  });

  it("ignores project files without a cwd", () => {
    expect(setting({ [project]: val("refuse") }, { cwd: undefined as unknown as string })).toEqual(
      {},
    );
  });

  it("holds an unrecognized value in user, project or local settings, marked invalid", () => {
    expect(setting({ [user]: val("sure") })).toEqual({
      value: "hold",
      source: user,
      invalid: true,
    });
    expect(setting({ [project]: val(5) })).toEqual({
      value: "hold",
      source: project,
      invalid: true,
    });
    expect(setting({ [local]: val("x") })).toEqual({ value: "hold", source: local, invalid: true });
    // A project value cannot loosen an invalid user value, and a refuse still raises it.
    expect(setting({ [user]: val("x"), [project]: val("refuse") })).toEqual({
      value: "refuse",
      source: project,
    });
  });

  it("refuses an unrecognized value in managed settings, and then ignores user settings", () => {
    expect(setting({ [managed]: val("maybe"), [user]: val("accept") })).toEqual({
      value: "refuse",
      source: managed,
      invalid: true,
    });
  });

  it("uses the managed path of each platform", () => {
    expect(claudeManagedSettingsPath("linux")).toBe("/etc/claude-code/managed-settings.json");
    expect(claudeManagedSettingsPath("darwin")).toContain("/Library/Application Support/");
    expect(claudeManagedSettingsPath("win32")).toContain("ClaudeCode");
    expect(
      setting({ [claudeManagedSettingsPath("darwin")]: val("refuse") }, { platform: "darwin" })
        .value,
    ).toBe("refuse");
  });

  it("reads real files by default", () => {
    const d = mkdtempSync(join(tmpdir(), "cvn-settings-"));
    try {
      writeFileSync(join(d, "settings.json"), val("hold"));
      const s = claudeInboundSetting({
        platform: "linux",
        home: "/nowhere",
        env: { CLAUDE_CONFIG_DIR: d },
      });
      expect(s).toEqual({ value: "hold", source: join(d, "settings.json") });
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("inboundDelivers is true only for no value or accept", () => {
    expect(inboundDelivers({})).toBe(true);
    expect(inboundDelivers({ value: "accept" })).toBe(true);
    expect(inboundDelivers({ value: "hold" })).toBe(false);
    expect(inboundDelivers({ value: "refuse" })).toBe(false);
  });
});

describe("claudeInboxNote", () => {
  let data: string;
  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), "cvn-note-"));
  });
  afterEach(() => rmSync(data, { recursive: true, force: true }));

  const deadPid = async (): Promise<number> => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const pid = child.pid as number;
    await new Promise((r) => child.once("exit", r));
    return pid;
  };

  it("claims a note holding the pid, in the inbox folder, keyed by the socket", () => {
    const n = claudeInboxNote(data);
    expect(n.claim(SOCK, process.pid)).toBe(true);
    const f = n.file(SOCK);
    expect(f.startsWith(join(data, CLAUDE_INBOX_FOLDER))).toBe(true);
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual({ pid: process.pid });
    expect(n.file("/other.sock")).not.toBe(f);
    expect(n.file(SOCK)).toBe(f);
  });

  it("reports active only for a live pid", async () => {
    const n = claudeInboxNote(data);
    expect(n.active(SOCK, () => true)).toBe(false);
    n.claim(SOCK, process.pid);
    expect(n.active(SOCK, (p) => p === process.pid)).toBe(true);
    expect(n.active(SOCK, () => false)).toBe(false);
  });

  it("arms, and a new claim resets armed and turn marks", () => {
    const n = claudeInboxNote(data);
    n.claim(SOCK, process.pid);
    expect(n.armed(SOCK)).toBe(false);
    n.arm(SOCK);
    n.turnStarted(SOCK);
    expect(n.armed(SOCK)).toBe(true);
    expect(n.turnSince(SOCK, 0)).toBe(true);
    n.claim(SOCK, process.pid);
    expect(n.armed(SOCK)).toBe(false);
    expect(n.turnSince(SOCK, 0)).toBe(false);
  });

  it("turnSince compares the turn time with `since`", () => {
    const n = claudeInboxNote(data);
    n.claim(SOCK, process.pid);
    expect(n.turnSince(SOCK, 0)).toBe(false);
    const before = Date.now();
    n.turnStarted(SOCK);
    expect(n.turnSince(SOCK, before)).toBe(true);
    expect(n.turnSince(SOCK, Date.now() + 60_000)).toBe(false);
  });

  it("claim prunes notes of dead processes and their side files, and keeps live ones", async () => {
    const n = claudeInboxNote(data);
    const dead = await deadPid();
    n.claim("/dead.sock", dead);
    n.arm("/dead.sock");
    n.turnStarted("/dead.sock");
    n.claim("/live.sock", process.pid);
    n.arm("/live.sock");
    n.claim(SOCK, process.pid);
    for (const g of ["", ".armed", ".turn"]) {
      expect(() => readFileSync(`${n.file("/dead.sock")}${g}`)).toThrow();
    }
    expect(n.active("/live.sock", (p) => p === process.pid)).toBe(true);
    expect(n.armed("/live.sock")).toBe(true);
  });

  it("claim prunes a note that is not valid JSON", () => {
    const n = claudeInboxNote(data);
    const folder = join(data, CLAUDE_INBOX_FOLDER);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "junk"), "not json");
    n.claim(SOCK, process.pid);
    expect(() => readFileSync(join(folder, "junk"))).toThrow();
  });

  it("releases only for the owning pid, taking the side files along", () => {
    const n = claudeInboxNote(data);
    n.claim(SOCK, process.pid);
    n.arm(SOCK);
    n.turnStarted(SOCK);
    n.release(SOCK, process.pid + 1);
    expect(n.active(SOCK, () => true)).toBe(true);
    expect(n.armed(SOCK)).toBe(true);
    n.release(SOCK, process.pid);
    expect(n.active(SOCK, () => true)).toBe(false);
    expect(n.armed(SOCK)).toBe(false);
    expect(n.turnSince(SOCK, 0)).toBe(false);
  });

  it("never throws on a data dir it cannot write", () => {
    const file = join(data, "plain");
    writeFileSync(file, "");
    const n = claudeInboxNote(join(file, "nested"));
    expect(n.claim(SOCK, process.pid)).toBe(false);
    expect(() => {
      n.arm(SOCK);
      n.turnStarted(SOCK);
      n.release(SOCK, process.pid);
    }).not.toThrow();
    expect(n.armed(SOCK)).toBe(false);
  });
});
