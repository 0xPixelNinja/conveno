import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect as netConnect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { compareVersions } from "./compat.js";

/**
 * Claude Code's own inbox (cross-session messaging,
 * https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket). Every session
 * binds a socket (a named pipe on Windows) and exports its path and a per-session token to its
 * children as `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`. Conveno's MCP server
 * is such a child: a `{"type":"user",...}` line it writes there starts a turn in an idle session, or
 * is read between tool calls in a busy one. When no `crossSessionInbound` value applies, Claude Code
 * delivers a message it verifies came from the session's own child, in every permission mode.
 *
 * The token stays in the MCP server's memory: it is only ever written to the socket, never stored,
 * logged or passed on.
 */

/**
 * Oldest Claude Code that delivered an own-child message to an idle session in Conveno's tests
 * (2.1.331 on Linux; 2.1.334 and 2.1.337 on Linux and 2.1.336 on Windows since). Messaging itself
 * is older (2.1.224, 2.1.234 on Windows), but the own-child rule is not in Claude Code's changelog.
 */
export const CLAUDE_INBOX_MIN_VERSION = "2.1.331";

/** `<data dir>/<folder>` holds one note per Claude Code session whose MCP server wakes it. */
export const CLAUDE_INBOX_FOLDER = "claude-inbox";

/** Claude Code closes a connection that sends no complete line within 30 s; a post takes far less. */
const POST_TIMEOUT_MS = 5_000;

export interface ClaudeInboxTarget {
  /** The socket or pipe path, exactly as Claude Code exported it. */
  path: string;
  /** Sent as the connection's first line. Required on Windows, optional elsewhere. */
  token?: string;
}

export type ClaudeInboxCheck =
  | { ok: true; target: ClaudeInboxTarget }
  | { ok: false; reason: string };

/** What `claudeInboxTarget` reads from a path; `fs.lstatSync` in production. */
export interface InboxStat {
  uid: number;
  mode: number;
  isSocket(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface InboxCheckOptions {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  /** The Claude Code version, when known (the MCP client's `clientInfo.version`). */
  version?: string | undefined;
  /** This process's uid (`process.getuid()`); unused on Windows. */
  uid?: number | undefined;
  lstat?: (path: string) => InboxStat;
}

/** A local named pipe: `\\.\pipe\<name>`, never a pipe on another computer (`\\host\pipe\...`). */
const WINDOWS_PIPE = /^\\\\\.\\pipe\\[A-Za-z0-9._-]+(?:\\[A-Za-z0-9._-]+)?$/;
/** Printable, no spaces or quotes to escape, sane length. Claude Code's tokens are 32 hex characters. */
const TOKEN = /^[A-Za-z0-9._~+/=-]{16,512}$/;

/**
 * Whether this process may post to its Claude Code session's inbox, and where. Never throws.
 *
 * - The variables must be set: Claude Code exports them only in a session that bound an inbox.
 * - A known version must be at least `CLAUDE_INBOX_MIN_VERSION`.
 * - Unix: the path must be an absolute socket path, not a symlink, owned by this user, in a
 *   directory that is not a symlink, owned by this user and not writable by others (so nobody
 *   else can swap the socket). Checked again before every post.
 * - Windows: the exact exported path, which must be a local named pipe, and a well-formed token,
 *   since Claude Code there drops a connection that does not open with it.
 */
export function claudeInboxTarget(o: InboxCheckOptions): ClaudeInboxCheck {
  const path = o.env.CLAUDE_CODE_MESSAGING_SOCKET?.trim();
  const rawToken = o.env.CLAUDE_CODE_MESSAGING_TOKEN?.trim();
  if (!path) return { ok: false, reason: "Claude Code did not give this session an inbox" };
  if (o.version !== undefined) {
    const cmp = compareVersions(o.version, CLAUDE_INBOX_MIN_VERSION);
    if (cmp !== undefined && cmp < 0) {
      return {
        ok: false,
        reason: `Claude Code ${o.version} is older than ${CLAUDE_INBOX_MIN_VERSION}`,
      };
    }
  }
  const token = rawToken && TOKEN.test(rawToken) ? rawToken : undefined;
  if (o.platform === "win32") {
    if (!WINDOWS_PIPE.test(path)) return { ok: false, reason: "the inbox is not a local pipe" };
    if (!token) return { ok: false, reason: "Claude Code did not give this session an inbox key" };
    return { ok: true, target: { path, token } };
  }
  const why = unixProblem(path, o.uid ?? process.getuid?.(), o.lstat ?? lstatSync);
  if (why) return { ok: false, reason: why };
  return { ok: true, target: { path, ...(token ? { token } : {}) } };
}

function unixProblem(
  path: string,
  uid: number | undefined,
  lstat: (p: string) => InboxStat,
): string | undefined {
  if (!path.startsWith("/")) return "the inbox path is not absolute";
  try {
    const s = lstat(path);
    if (s.isSymbolicLink() || !s.isSocket()) return "the inbox is not a socket";
    if (uid !== undefined && s.uid !== uid) return "the inbox belongs to another user";
    const d = lstat(dirname(path));
    if (d.isSymbolicLink() || !d.isDirectory()) return "the inbox folder is not a plain folder";
    if (uid !== undefined && d.uid !== uid) return "the inbox folder belongs to another user";
    if ((d.mode & 0o022) !== 0) return "other users can write to the inbox folder";
  } catch {
    return "the inbox socket is missing";
  }
  return undefined;
}

export interface PostOptions {
  /** Claude Code's `msg_id`. Unique per message. */
  msgId: string;
  timeoutMs?: number;
  /** `net.connect` in production. */
  connect?: (path: string) => Socket;
}

/**
 * Write one user message to the inbox: the auth line (when there is a token), then the message, then
 * close. True once both lines were written and the connection closed cleanly. Claude Code answers
 * nothing on the socket, so true means "handed over", not "delivered": an inbound `hold` keeps the
 * message from Claude without telling the sender. Never throws.
 */
export function postToClaudeInbox(
  target: ClaudeInboxTarget,
  text: string,
  o: PostOptions,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let sock: Socket;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok) sock?.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), o.timeoutMs ?? POST_TIMEOUT_MS);
    try {
      sock = (o.connect ?? netConnect)(target.path);
    } catch {
      done(false);
      return;
    }
    let written = false;
    sock.on("error", () => done(false));
    sock.on("close", (hadError) => done(written && !hadError));
    sock.on("connect", () => {
      const lines = [
        ...(target.token ? [JSON.stringify({ type: "auth", token: target.token })] : []),
        JSON.stringify({
          type: "user",
          message: { role: "user", content: text },
          msg_id: o.msgId,
        }),
      ];
      sock.end(`${lines.join("\n")}\n`, () => {
        written = true;
      });
    });
  });
}

export type InboundValue = "accept" | "hold" | "refuse";

export interface InboundSetting {
  /** The value that applies. Undefined: none, so Claude Code decides per message. */
  value?: InboundValue;
  /** The settings file it comes from. */
  source?: string;
  /** A file holds a value Claude Code does not recognize (it then holds messages). */
  invalid?: boolean;
}

export interface InboundOptions {
  platform: NodeJS.Platform;
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The project folder: its `.claude/settings.json` and `.claude/settings.local.json` count too. */
  cwd?: string;
  /** Reads a file's text; undefined when it is missing. */
  read?: (path: string) => string | undefined;
}

/** Where Claude Code reads a `managed-settings.json` file (https://code.claude.com/docs/en/settings). */
export function claudeManagedSettingsPath(platform: NodeJS.Platform): string {
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-settings.json";
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  return "/etc/claude-code/managed-settings.json";
}

/** User settings: `CLAUDE_CONFIG_DIR/settings.json`, else `~/.claude/settings.json`. */
export function claudeUserSettingsPath(o: Pick<InboundOptions, "home" | "env">): string {
  const dir = o.env.CLAUDE_CONFIG_DIR;
  return dir ? join(dir, "settings.json") : join(o.home, ".claude", "settings.json");
}

const RANK: Record<InboundValue, number> = { accept: 0, hold: 1, refuse: 2 };

const readText = (p: string): string | undefined => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
};

/** A file's `crossSessionInbound`: absent, a known value, or "invalid". Unreadable JSON counts as absent. */
function inboundIn(text: string | undefined): InboundValue | "invalid" | undefined {
  if (text === undefined) return undefined;
  let v: unknown;
  try {
    const j: unknown = JSON.parse(text);
    if (typeof j !== "object" || j === null || !("crossSessionInbound" in j)) return undefined;
    v = (j as Record<string, unknown>).crossSessionInbound;
  } catch {
    return undefined;
  }
  return v === "accept" || v === "hold" || v === "refuse" ? v : "invalid";
}

/**
 * The `crossSessionInbound` value Claude Code applies, from the files Conveno can see (docs,
 * settings-reference#crosssessioninbound): managed settings first, then user settings, and the
 * first value found wins; a project or local `hold` or `refuse` applies when it is stricter. A value
 * Claude Code does not recognize holds messages (refuses them in managed settings). A `--settings`
 * flag cannot be seen from here.
 */
export function claudeInboundSetting(o: InboundOptions): InboundSetting {
  const read = o.read ?? readText;
  const managedPath = claudeManagedSettingsPath(o.platform);
  const userPath = claudeUserSettingsPath(o);
  const projectPaths = o.cwd
    ? [join(o.cwd, ".claude", "settings.json"), join(o.cwd, ".claude", "settings.local.json")]
    : [];
  let best: InboundSetting = {};
  const raise = (value: InboundValue, source: string, invalid = false) => {
    if (best.value === undefined || RANK[value] > RANK[best.value]) {
      best = { value, source, ...(invalid ? { invalid } : {}) };
    }
  };

  const managed = inboundIn(read(managedPath));
  const user = inboundIn(read(userPath));
  if (managed === "invalid") raise("refuse", managedPath, true);
  else if (managed !== undefined) best = { value: managed, source: managedPath };
  else if (user !== undefined && user !== "invalid") best = { value: user, source: userPath };
  if (user === "invalid") raise("hold", userPath, true);
  for (const p of projectPaths) {
    const v = inboundIn(read(p));
    if (v === "invalid") raise("hold", p, true);
    else if (v === "hold" || v === "refuse") raise(v, p);
  }
  return best;
}

/** Messages Conveno posts reach Claude: no value applies, or `accept`. */
export const inboundDelivers = (s: InboundSetting): boolean =>
  s.value === undefined || s.value === "accept";

/**
 * The note an MCP server leaves while it wakes its Claude Code session through the inbox, so that
 * session's background hook listener stands down: the daemon keeps one listener per session, and
 * two would keep replacing each other. Keyed by the socket path, which both see; it holds only the
 * server's pid. A note whose pid is gone does not count.
 *
 * The hook listener still decides when the session may be woken (not before a new window's first
 * prompt, unless asked): where it would listen, it arms the note instead, and the server waits on
 * the inbox only once armed.
 */
export function claudeInboxNote(dataDir: string) {
  const file = (socketPath: string): string =>
    join(
      dataDir,
      CLAUDE_INBOX_FOLDER,
      createHash("sha256").update(socketPath).digest("hex").slice(0, 32),
    );
  return {
    file,
    /** Best effort: false when the note could not be written. */
    claim(socketPath: string, pid: number): boolean {
      try {
        const f = file(socketPath);
        mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
        // A new note starts unarmed, whatever an earlier process with this socket left.
        rmSync(`${f}.armed`, { force: true });
        rmSync(`${f}.turn`, { force: true });
        pruneDead(dirname(f));
        writeFileSync(f, JSON.stringify({ pid }), { mode: 0o600 });
        return true;
      } catch {
        return false;
      }
    },
    /** Removes the note if `pid` still owns it. */
    release(socketPath: string, pid: number): void {
      try {
        const f = file(socketPath);
        if (readPid(f) !== pid) return;
        for (const g of [f, `${f}.armed`, `${f}.turn`]) rmSync(g, { force: true });
      } catch {
        // ignore
      }
    },
    /**
     * The hook listener let the session be woken. Best effort. `token` tells the arming listeners
     * apart: the newest arm leaves its own, and an older listener standing by sees it is replaced.
     */
    arm(socketPath: string, token = ""): void {
      try {
        writeFileSync(`${file(socketPath)}.armed`, token, { mode: 0o600 });
      } catch {
        // ignore
      }
    },
    /** What the newest `arm` left, or undefined when none is there. */
    armToken(socketPath: string): string | undefined {
      try {
        return readFileSync(`${file(socketPath)}.armed`, "utf8");
      } catch {
        return undefined;
      }
    },
    armed(socketPath: string): boolean {
      try {
        lstatSync(`${file(socketPath)}.armed`);
        return true;
      } catch {
        return false;
      }
    },
    /** A turn started in the session (its UserPromptSubmit hook). Best effort. */
    turnStarted(socketPath: string): void {
      try {
        writeFileSync(`${file(socketPath)}.turn`, String(Date.now()), { mode: 0o600 });
      } catch {
        // ignore
      }
    },
    /** A turn started at or after `since` (ms). */
    turnSince(socketPath: string, since: number): boolean {
      try {
        return Number(readFileSync(`${file(socketPath)}.turn`, "utf8")) >= since;
      } catch {
        return false;
      }
    },
    /** Some live process wakes this session through the inbox. */
    active(socketPath: string, isAlive: (pid: number) => boolean): boolean {
      const pid = readPid(file(socketPath));
      return pid !== undefined && isAlive(pid);
    },
  };
}

/** Remove notes (and their side files) whose process is gone. */
function pruneDead(folder: string, isAlive = defaultAlive): void {
  try {
    for (const name of readdirSync(folder)) {
      if (name.includes(".")) continue;
      const pid = readPid(join(folder, name));
      if (pid !== undefined && isAlive(pid)) continue;
      for (const g of [name, `${name}.armed`, `${name}.turn`]) {
        rmSync(join(folder, g), { force: true });
      }
    }
  } catch {
    // ignore
  }
}

const defaultAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

function readPid(f: string): number | undefined {
  try {
    const j: unknown = JSON.parse(readFileSync(f, "utf8"));
    const pid = (j as { pid?: unknown } | null)?.pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}
