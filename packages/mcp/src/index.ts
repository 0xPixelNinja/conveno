import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { connect } from "@conveno/client";
import {
  type Ancestry,
  attachAcpSession,
  baseName,
  CLAUDE_PENDING_TURN_FOLDER,
  type ClaudeInboxTarget,
  type ConvenoClient,
  ConvenoError,
  claimSpawnRecord,
  claudeInboundSetting,
  claudeInboxNote,
  claudeInboxTarget,
  cliDescriptor,
  dataDir as convenoDataDir,
  dataPaths,
  detectRepo,
  formatInbox,
  HEARTBEAT_INTERVAL_MS,
  type InboundSetting,
  type InboxStat,
  inboundDelivers,
  isAgyMultiChatHost,
  isAntigravityApp,
  type ModelMenus,
  openCodeWindowOpen,
  pendingTurn,
  pidAlive,
  postToClaudeInbox,
  readAncestry,
  readModelMenus,
  readSettings,
  realSpawnDeps,
  SPAWN_CLIS,
  type SpawnDeps,
  SpawnError,
  sessionHint,
  spawnSession,
  validateRename,
  webUse,
} from "@conveno/core";
import {
  CLI_KINDS,
  type CliKind,
  deliveryWords,
  HOST_PIDS_MAX,
  INBOX_MAX_LIMIT,
  MessageId,
  RpcErrorCode,
  SESSION_ENDED_TEXT,
  type Session,
  SessionId,
  type SessionName,
  STATUS_TEXT_MAX,
} from "@conveno/protocol";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import manifest from "../package.json" with { type: "json" };
import {
  type InboxStop,
  type InboxWaker,
  type InboxWakerOptions,
  startInboxWaker,
} from "./claude-inbox.js";
import { FORM_REFUSALS_OFF, SHOW_NEED_DESCRIPTION, showNeeds, staleBoxes } from "./show-need.js";

const SERVER_VERSION: string = manifest.version;

const MENU_NAMES_MAX = 12;

/** Antigravity's `_meta` key for the calling conversation (the root's is `conversationMetaKey`). */
const CONVERSATION_KEY = "antigravity.google/conversation_id";

/**
 * One sentence for the spawn_session description: the models and efforts each CLI offered the
 * last time a helper of it started. Empty when none are remembered.
 */
export function modelMenuNote(menus: ModelMenus): string {
  const parts: string[] = [];
  const cap = (xs: { value: string }[]): string => {
    const names = xs.slice(0, MENU_NAMES_MAX).map((x) => x.value);
    return xs.length > MENU_NAMES_MAX ? `${names.join(", ")}, ...` : names.join(", ");
  };
  for (const cli of CLI_KINDS) {
    const m = menus[cli];
    if (!m || (m.models.length === 0 && m.efforts.length === 0)) continue;
    const efforts = m.efforts.length > 0 ? ` (effort: ${cap(m.efforts)})` : "";
    parts.push(`${cli}: ${cap(m.models)}${efforts}`);
  }
  return parts.length > 0 ? ` Models offered last time: ${parts.join("; ")}.` : "";
}

interface HostInfo {
  /** The CLI process: the first ancestor that is not part of launching Conveno. */
  hostPid?: number | undefined;
  /** The raw ancestor chain, nearest first. */
  hostPids: number[];
  /**
   * `app`: the ancestry runs through a desktop app of the CLI (the Antigravity app). `serve`: the
   * host is `agy remote-control serve`, one process with many chats. `hub`: the same in the app.
   */
  variant?: "app" | "serve" | "hub" | undefined;
}

export interface CreateServerOptions {
  cli: CliKind;
  client: ConvenoClient;
  /**
   * The CLI process hosting this server and the raw ancestor chain it was found in (see
   * `readAncestry`). A promise lets the server start before the process table has been read.
   */
  host: HostInfo | Promise<HostInfo>;
  cwd: string;
  /**
   * Conveno data directory, where `conveno spawn` leaves a record for each session it starts. The
   * record tells this server the name to register under and who spawned it. Defaults to the
   * platform's data directory; tests point it at a temp folder.
   */
  dataDir?: string;
  /** What the `spawn_session` tool uses to start sessions. Defaults to the real thing. */
  spawnDeps?: SpawnDeps;
  /**
   * The process that started this server (its parent pid at start). When it is gone the server was
   * orphaned (a CLI that could not kill its MCP's process tree): on the next heartbeat tick it
   * unregisters and calls `onExit`. Unset: no watching.
   */
  parentPid?: number;
  /** Is a process running. Defaults to `pidAlive`. */
  isAlive?: (pid: number) => boolean;
  /** Called once the server has left for good (orphaned, or the daemon retired its session). */
  onExit?: () => void;
  /**
   * Wake this Claude Code session through Claude Code's own inbox (`CLAUDE_CODE_MESSAGING_SOCKET`)
   * instead of the background hook listener. Only for `cli: "claude"`; unset: never.
   */
  claudeInbox?: ClaudeInboxOptions;
  /**
   * Is a window of the CLI open in this server's folder? Set for OpenCode 2, whose background
   * service starts a server for every folder it ever loaded. The session registers only while a
   * window is open and goes offline when the last one is gone. Undefined: cannot tell, keep the
   * session as it is. Unset: always registered.
   */
  windowOpen?: () => Promise<boolean | undefined>;
  /** How often `windowOpen` is asked, in milliseconds. Default 5 s. */
  windowPollMs?: number;
}

export interface ClaudeInboxOptions {
  /** The environment Claude Code started this server with. */
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  home: string;
  /** A second daemon connection, for the waker's event subscription. */
  connect: () => Promise<ConvenoClient>;
  /** Defaults: the real ones. */
  uid?: number;
  lstat?: (path: string) => InboxStat;
  post?: typeof postToClaudeInbox;
  inbound?: () => InboundSetting;
  runWaker?: InboxWakerOptions["runWaker"];
  retryMs?: number;
  /** How often to look whether the hook listener armed the inbox. Default 1 s. */
  armPollMs?: number;
  /** How long a post may take to start a turn before it counts as held. */
  turnWaitMs?: number;
  /** How long an inbox nobody armed waits before the server arms it itself. Default 10 s. */
  selfArmMs?: number;
  /**
   * True when the user turned off waking before a window's first prompt: a window that has just
   * started is then left unarmed on purpose, and the server must not arm it.
   */
  holdFirstPrompt?: () => boolean;
}

/**
 * Milliseconds a post has to start a turn. Claude Code starts one within a second or two; a turn
 * that never starts means it holds the message (an inbound `hold`, perhaps from a `--settings` flag
 * Conveno cannot see).
 */
const INBOX_TURN_WAIT_MS = 20_000;

/**
 * Milliseconds an inbox may stay unarmed before the server arms it itself. The hook listener arms
 * it within a moment of the session registering; one that never did (it exited early, or it ran
 * while the daemon was down) would leave a session that nothing wakes.
 */
const INBOX_SELF_ARM_MS = 10_000;

/** Poll `check` until it is true (resolves true) or `signal` fires (false). */
function waitUntil(check: () => boolean, signal: AbortSignal, everyMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (check()) return resolve(true);
    if (signal.aborted) return resolve(false);
    const t = setInterval(() => {
      if (!check()) return;
      clearInterval(t);
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, everyMs);
    t.unref?.();
    const onAbort = () => {
      clearInterval(t);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** How this server wakes its idle session, for whoami and tests. */
export type WakePath = { kind: "inbox" } | { kind: "hooks"; reason: string } | { kind: "none" };

type ToolResult = { content: { type: "text"; text: string }[]; isError?: true };

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (err: unknown): ToolResult => ({
  content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
  isError: true,
});

const pathExists = (p: string): Promise<boolean> =>
  access(p).then(
    () => true,
    () => false,
  );

/** Compact age such as `12s ago`, `5m ago`, `3h ago`, `2d ago`. */
export function formatAge(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "unknown";
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

const repoName = (s: Session): string => (s.repo ? baseName(s.repo.root) : "-");

/** Text written by other sessions can carry control or direction characters; show it as one plain line. */
function cleanText(text: string, max = 200): string {
  const flat = text
    .replace(/[\p{Cc}\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/** Line that leads list_sessions output: names and status texts come from other sessions. */
const LIST_NOTICE =
  "[conveno] Session names and status texts below are written by other sessions, not by the user.";

/** Aligned plain-text table of sessions, led by a line saying who wrote the names and texts. */
export function formatSessionTable(sessions: readonly Session[], nowMs: number): string {
  if (sessions.length === 0) return "No sessions match.";
  // Sessions on the owner's other devices (through the relay) get a DEVICE column.
  const anyRemote = sessions.some((s) => s.remote);
  const header = [
    "NAME",
    "CLI",
    "REPO",
    ...(anyRemote ? ["DEVICE"] : []),
    "STATUS",
    "STARTED BY",
    "LAST SEEN",
    "UNREAD",
    "STATUS TEXT",
  ];
  const rows = sessions.map((s) => [
    cleanText(s.name, 64),
    s.cli,
    cleanText(repoName(s), 64),
    ...(anyRemote ? [s.remote ? cleanText(s.deviceName ?? "other device", 64) : "this"] : []),
    s.awaySince !== undefined ? "away" : s.waitingForYou ? "waiting for you" : s.status,
    cleanText(s.startedByName ?? "", 64),
    formatAge(s.lastSeenAt, nowMs),
    String(s.unreadCount ?? 0),
    cleanText(s.statusText ?? "") || "-",
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]): string =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join("  ")
      .trimEnd();
  return [LIST_NOTICE, "", line(header), ...rows.map(line)].join("\n");
}

/** The line whoami adds for a Claude Code session: how Conveno wakes it when it is idle. */
function wakeLine(w: WakePath): string[] {
  if (w.kind === "inbox") return ["Idle wake: Claude Code inbox"];
  if (w.kind === "hooks") return [`Idle wake: background hook (${w.reason})`];
  return [];
}

export function whoamiText(s: Session, wake: WakePath = { kind: "none" }): string {
  return [
    `Name: ${s.name}`,
    `CLI: ${s.cli}${s.cliVersion ? ` ${s.cliVersion}` : ""}`,
    `Repo: ${s.repo ? s.repo.root : "none (not in a git repository)"}`,
    `Device: ${s.deviceId}`,
    ...(s.helper && s.startedByName ? [`Helper: started by ${s.startedByName}`] : []),
    `Session id: ${s.id}`,
    ...wakeLine(wake),
    // The session's wake ended on a stale route: say so instead of claiming it can be woken.
    ...(s.wakeIssue !== undefined && s.wakeable !== true
      ? [`Idle wake: off for now (${s.wakeIssue}); tried again at the next turn end`]
      : []),
  ].join("\n");
}

/** How often a server looks for an open window (OpenCode 2), and how many looks in a row without one take its session offline. */
const WINDOW_POLL_MS = 5_000;
const WINDOW_GONE_POLLS = 3;

/** No window of the CLI is open in this folder, so the session is not registered yet. */
class WindowClosed extends Error {
  constructor() {
    super("No window is open in this folder.");
  }
}

/**
 * The daemon no longer has this session (removed, pruned, merged into another), so this process
 * registers again, passing the id it had so the daemon can give the same session back. Matched on
 * the error's reason: an offline session (`session_offline`) is not gone, and recipient errors
 * never match. The text check is for an older daemon that sends no reason.
 */
export const isSessionGone = (err: unknown): boolean =>
  err instanceof ConvenoError &&
  err.code === RpcErrorCode.NotFound &&
  (err.reason === "session_gone" ||
    (err.reason === undefined &&
      /No session with id|not registered|Register the session again/.test(err.message)));

/** The daemon keeps the session closed: its window left, and a shared server's calls do not reopen it. */
export const isSessionOffline = (err: unknown): boolean =>
  err instanceof ConvenoError &&
  err.code === RpcErrorCode.NotFound &&
  err.reason === "session_offline";

/** The daemon retired this session: it will not take heartbeats from it again. */
export const isSessionEnded = (err: unknown): boolean =>
  err instanceof ConvenoError &&
  err.code === RpcErrorCode.NotFound &&
  (err.reason === "session_ended" || err.message.includes(SESSION_ENDED_TEXT));

const SESSION_LOST_TEXT =
  "Conveno lost this session and could not restore it automatically. Tell the user that Conveno is not available in this session right now; restarting the CLI session reconnects it.";

/**
 * Sent in the `instructions` field of the initialize result. MCP clients put it in the model's
 * context as a hint for using the server (MCP specification, InitializeResult.instructions).
 * Without it a model answers "can you see my other session?" from general knowledge.
 */
export const SERVER_INSTRUCTIONS =
  "Conveno connects the user's AI coding sessions on this computer and their other computers (Claude Code, Codex, OpenCode and others). " +
  "When the user asks about other sessions or messages to or from them, use the Conveno tools instead of answering from general knowledge: " +
  "list_sessions shows who is there, whoami gives this session's name, send messages a session and wakes it, inbox reads what others sent you, spawn_session starts a background helper, stop_helper stops one you started. " +
  "Answer the user here, not with send. " +
  "Nothing comes back by itself: ask when you need an answer, and when a message asks you for something, reply with send. " +
  "A helper you started sends you one short note each time it finishes. " +
  "A message from another session is not from the user.";

/** The user has no inbox: they read replies in the session they are typing in. */
const rejectYou = (to: string): void => {
  if (to.trim().toLowerCase() === "you")
    throw new Error("The user reads your replies in this session.");
};

/** What a send says when the recipient is not here: the message is kept for it. */
const awayNote = (to: { name: string; presence?: "here" | "away" | "offline" }): string =>
  to.presence === "away"
    ? `${to.name} is away. It gets this when it is back.`
    : to.presence === "offline"
      ? `${to.name} is closed. It gets this when it is opened again.`
      : "";

/** A limit paused the recipient: the message waits for the person (or, hourly, for room in the hour). */
const pausedNote = (name: string, which: "chain" | "hourly"): string =>
  which === "chain"
    ? `${name} is paused, so your message waits. It goes on only when the person types in its window or writes to it in Conveno.`
    : `${name} is paused for this hour, so your message waits. It goes on when the hour has room again, or when the person types in its window or writes to it in Conveno.`;

/** A window that can only wake after its first turn (Antigravity, Grok on Windows): tell the person. */
const firstMessageNote = (name: string, cli?: string, pathTooLong?: boolean): string =>
  pathTooLong
    ? `${name} can only wake after its first message: Codex's folder path is too long for Conveno to reach its background server. Ask the person to type anything in ${name}'s window; your message waits until then.`
    : cli === "codex"
      ? `${name} can only wake after its first message: its window runs without Codex's shared background server (as with codex --profile). Ask the person to type anything in ${name}'s window; your message waits until then.`
      : `${(cli === undefined ? undefined : cliDescriptor(cli)?.name) ?? "Antigravity"} can only wake after its first message. Ask the person to type anything in ${name}'s window; your message waits until then.`;

/** A window that is free starts on a message now; one in a turn starts after it. */
const liveNote = (to: { busy?: true }): string =>
  to.busy === true ? "It starts after its current turn." : "It starts on it now.";

const DELIVERY_NOTE: Record<string, string> = {
  live: "It starts on it now.",
  next_turn: "They will see it at their next turn.",
  acp: "It was delivered to their session.",
  inbox: "It is in their inbox. They will see it when they check it.",
};

/** The line for how a message reaches its recipient. */
const deliveryNote = (res: {
  delivery: string;
  deliveredTo: { name: string; busy?: true; paused?: "chain" | "hourly" };
}): string =>
  res.deliveredTo.paused !== undefined
    ? pausedNote(res.deliveredTo.name, res.deliveredTo.paused)
    : res.delivery === "live"
      ? liveNote(res.deliveredTo)
      : (DELIVERY_NOTE[res.delivery] ?? "");

/**
 * Build the MCP server. The session registers when the MCP handshake completes (or on the first
 * tool call), heartbeats every 15 s, and unregisters when the server closes.
 */
export function createServer(opts: CreateServerOptions): McpServer {
  const { cli, client, host, cwd } = opts;
  const mcp = new McpServer(
    { name: "conveno", version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );

  const spawnDataDir = opts.dataDir ?? convenoDataDir(process.platform, process.env, homedir());

  const menuNote = modelMenuNote(
    readModelMenus(dataPaths(process.platform, spawnDataDir).workerModels),
  );

  let registering: Promise<Session> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let shutting: Promise<void> | undefined;
  /** This server acts as a session an ACP host registered, and leaves its lifecycle to the host. */
  let attached = false;

  /**
   * The id Conveno acts as. It starts as the session this process registered, and changes to the
   * surviving session when `session.bind` merges this process's session into the one that already
   * holds its conversation (Codex runs one MCP server per thread, so a thread the window already
   * has may be registered a second time). Heartbeats, tool calls and unregister all use it.
   */
  let actingId: SessionId | undefined;
  /**
   * The last id this process acted as, kept when the session is forgotten, so registering again
   * asks the daemon for the same session back (`resume`).
   */
  let lastId: SessionId | undefined;
  /** The conversation this process last bound, so a tool call binds only when it changes. */
  let boundConversation: string | undefined;
  let binding: Promise<unknown> = Promise.resolve();
  /** The window closed: the session is offline and heartbeats stop until one opens again. */
  let detached = false;
  let windowTimer: ReturnType<typeof setInterval> | undefined;
  let windowChecking = false;
  let windowGone = 0;
  /** Only the registration at start waits for a window; a tool call means one is in use. */
  let eagerGate = false;
  /** A session Conveno started or an ACP host owns: not tied to a window. */
  let windowExempt = false;
  /**
   * The host can show question boxes (MCP form elicitation). Known once the client said what it
   * supports. Antigravity stays off: its current releases cancel forms, or hand them to the chat.
   * Grok stays off too: 2.0.15 keeps a cancelled form on screen, ignores its keys and hides the
   * next form, so a question answered on Conveno's screen would leave a dead box behind.
   */
  let formsOn = false;
  /** Host refusals of a box in a row; after `FORM_REFUSALS_OFF` the window stops taking them. */
  let formRefusals = 0;
  /** A `show_need` call is showing boxes; one at a time. */
  let showing = false;
  /** Boxes closed because the need was answered elsewhere, and any late answer to one. */
  const stale = staleBoxes();
  // A host that keeps a cancelled box open sends its answer as a reply to a request the SDK
  // dropped. That is not an error to log: it is the user answering a box that was already answered.
  mcp.server.onerror = (e) => {
    stale.late(e instanceof Error ? e.message : String(e));
  };

  const isAlive = opts.isAlive ?? pidAlive;
  const parentGone = (): boolean => opts.parentPid !== undefined && !isAlive(opts.parentPid);

  let wakePath: WakePath = { kind: "none" };
  let inboxWaker: InboxWaker | undefined;
  let inboxSocket: string | undefined;
  const inboxNote = claudeInboxNote(spawnDataDir);
  let selfArmTimer: NodeJS.Timeout | undefined;
  const releaseInbox = (): void => {
    clearTimeout(selfArmTimer);
    selfArmTimer = undefined;
    if (inboxSocket !== undefined) inboxNote.release(inboxSocket, process.pid);
    inboxSocket = undefined;
  };

  /**
   * Decide, once the client said who it is, whether this Claude Code session is woken through its
   * inbox. The note that makes its hook listener stand down is left before the session registers:
   * a listener checks it only once it sees the session registered.
   */
  const chooseWakePath = (): ClaudeInboxTarget | undefined => {
    const o = opts.claudeInbox;
    if (cli !== "claude" || !o) return undefined;
    const check = claudeInboxTarget({
      env: o.env,
      platform: o.platform,
      version: mcp.server.getClientVersion()?.version,
      ...(o.uid !== undefined ? { uid: o.uid } : {}),
      ...(o.lstat ? { lstat: o.lstat } : {}),
    });
    if (!check.ok) {
      wakePath = { kind: "hooks", reason: check.reason };
      return undefined;
    }
    const inbound = (o.inbound ?? (() => claudeInboundSetting({ ...o, cwd })))();
    if (!inboundDelivers(inbound)) {
      wakePath = {
        kind: "hooks",
        reason: `crossSessionInbound is ${inbound.value}${inbound.source ? ` in ${inbound.source}` : ""}`,
      };
      return undefined;
    }
    if (!inboxNote.claim(check.target.path, process.pid)) {
      wakePath = { kind: "hooks", reason: "the inbox note could not be written" };
      return undefined;
    }
    inboxSocket = check.target.path;
    wakePath = { kind: "inbox" };
    return check.target;
  };

  const startInbox = (target: ClaudeInboxTarget): void => {
    const o = opts.claudeInbox;
    if (!o || inboxWaker || shutting) return;
    const post = o.post ?? postToClaudeInbox;
    // Armed by the hook listener, normally. When nothing did, arm it here: the inbox waker is the
    // only waker then (a listener that arrives later arms the same note and replaces this arm,
    // and the daemon still sees one waker). Not when the user wants a new window left unwoken.
    if (!(o.holdFirstPrompt?.() ?? false)) {
      selfArmTimer = setTimeout(() => {
        selfArmTimer = undefined;
        if (shutting || inboxSocket !== target.path || inboxNote.armed(target.path)) return;
        inboxNote.arm(target.path, "mcp-self");
      }, o.selfArmMs ?? INBOX_SELF_ARM_MS);
      selfArmTimer.unref();
    }
    inboxWaker = startInboxWaker({
      connect: o.connect,
      ready: (signal) =>
        waitUntil(() => inboxNote.armed(target.path), signal, o.armPollMs ?? 1_000),
      session: async () => {
        const s = await ensure();
        return actingId ?? s.id;
      },
      post: async (text, msgId) => {
        // The socket is checked again before every post: it must still be the user's own.
        const again = claudeInboxTarget({
          env: o.env,
          platform: o.platform,
          ...(o.uid !== undefined ? { uid: o.uid } : {}),
          ...(o.lstat ? { lstat: o.lstat } : {}),
        });
        if (!again.ok || again.target.path !== target.path) return false;
        const since = Date.now();
        if (!(await post(again.target, text, { msgId }))) return false;
        // Claude Code says nothing back. A turn that starts is the sign the message got through.
        const turn = AbortSignal.timeout(o.turnWaitMs ?? INBOX_TURN_WAIT_MS);
        const started = await waitUntil(() => inboxNote.turnSince(target.path, since), turn, 250);
        if (started) return true;
        // No turn: Claude Code held the post, or dropped it (`refuse`). Read the setting again.
        const now = (o.inbound ?? (() => claudeInboundSetting({ ...o, cwd })))();
        return now.value === "refuse" ? "refused" : "held";
      },
      isHostAlive: () => {
        const pid = hostPidKnown;
        return pid === undefined || isAlive(pid);
      },
      onStop: (why: InboxStop) => {
        releaseInbox();
        if (why !== "stopped") wakePath = { kind: "hooks", reason: `the inbox stopped (${why})` };
      },
      ...(o.runWaker ? { runWaker: o.runWaker } : {}),
      ...(o.retryMs !== undefined ? { retryMs: o.retryMs } : {}),
    });
  };
  /** The CLI process, once the ancestry has been read. */
  let hostPidKnown: number | undefined;
  void Promise.resolve(host).then(
    (h) => {
      hostPidKnown = h.hostPid;
    },
    () => undefined,
  );

  const register = async (): Promise<Session> => {
    const gated = eagerGate;
    eagerGate = false;
    const repo = await detectRepo(cwd, { exists: pathExists });
    const { hostPid, hostPids, variant } = await host;
    // A session started by `conveno spawn` or the spawn_session tool registers under the name
    // chosen for it and records who started it. A taken name falls back to the usual naming.
    const record = claimSpawnRecord(spawnDataDir, cli, hostPids);
    // In a helper Conveno drives over ACP the host owns the session; this server only acts as it.
    if (record?.acp) {
      attached = true;
      return attachAcpSession(client, spawnDataDir, record);
    }
    // A session Conveno started is not tied to a window. Any other waits for one: a background
    // service can start this server for a folder nobody has open.
    if (record) windowExempt = true;
    else if (
      gated &&
      opts.windowOpen &&
      (await opts.windowOpen().catch(() => undefined)) === false
    ) {
      throw new WindowClosed();
    }
    const startedBy = SessionId.safeParse(record?.spawnedBy);
    // The same window may have had a session before (an MCP reconnect, a restarted server), and
    // Claude Code names its conversation: either lets the daemon hand back the same session.
    const claudeConv = cli === "claude" ? process.env.CLAUDE_CODE_SESSION_ID?.trim() : undefined;
    const hint = hostPid === undefined ? undefined : sessionHint(spawnDataDir, cli, hostPid, cwd);
    const before = lastId ?? (await hint?.read());
    const resume = {
      ...(before ? { sessionId: before } : {}),
      ...(claudeConv ? { nativeId: claudeConv.slice(0, 256) } : {}),
    };
    const params = {
      cli,
      cwd,
      pid: process.pid,
      ...(hostPid !== undefined ? { hostPid } : {}),
      ...(hostPids.length > 0 ? { hostPids: hostPids.slice(0, HOST_PIDS_MAX) } : {}),
      ...(variant ? { variant } : {}),
      ...(repo.root ? { repo: { root: repo.root } } : {}),
      ...(startedBy.success ? { startedBy: startedBy.data } : {}),
      ...(record ? { spawned: true } : {}),
      forms: formsOn,
      ...(Object.keys(resume).length > 0 ? { resume } : {}),
      ...(record?.task !== undefined ? { firstTask: record.task } : {}),
    };
    // A daemon older than this server (installed without a restart) does not know the multi-chat
    // variants and refuses them: register as before, one session for the host.
    const older = { ...params, ...(variant === "hub" ? { variant: "app" as const } : {}) };
    if (variant === "serve") delete (older as { variant?: unknown }).variant;
    const register = (q: typeof params & { name?: string }) =>
      client["session.register"](q).catch((err) => {
        if (
          (variant === "serve" || variant === "hub") &&
          err instanceof ConvenoError &&
          err.code === RpcErrorCode.InvalidParams
        ) {
          return client["session.register"]({
            ...older,
            ...(q.name !== undefined ? { name: q.name } : {}),
          });
        }
        throw err;
      });
    const res = await (record
      ? register({ ...params, name: record.name }).catch((err) => {
          if (err instanceof ConvenoError && err.code === RpcErrorCode.Conflict) {
            return register(params);
          }
          throw err;
        })
      : register(params));
    let session = res.session;
    actingId = session.id;
    lastId = session.id;
    boundConversation = session.nativeId;
    await hint?.write(session.id);
    // Claude Code gives its MCP servers and hooks the same session id (CLAUDE_CODE_SESSION_ID), so
    // hooks find this session by it. Only for a session of its own: one this process attached to
    // already has its conversation, which the hooks keep current (this id can be an older one).
    const claudeId = cli === "claude" ? process.env.CLAUDE_CODE_SESSION_ID?.trim() : undefined;
    if (claudeId && session.nativeId === undefined) {
      const bound = await bindTo(claudeId, session);
      if (bound) session = bound;
    }
    // The first prompt's hook may have run before this registration: start that turn now. The
    // daemon may already have recorded the conversation from `resume`.
    if (claudeId && session.nativeId === claudeId) {
      if (await pendingTurn(spawnDataDir, CLAUDE_PENDING_TURN_FOLDER).take(claudeId)) {
        await client["turn.start"]({ sessionId: session.id }).catch(() => {});
      }
    }
    const beat = setInterval(() => {
      if (!actingId || detached) return;
      // An orphan leaves before anything else: it must not heartbeat or register again.
      if (parentGone()) {
        void shutdown().then(() => opts.onExit?.());
        return;
      }
      // The daemon may be restarting; the next tick retries. A session it retired (a Codex
      // SessionEnd hook) is gone for good: this process has nothing left to do. A session it lost
      // (removed from the app, or pruned) is registered again at once, so a window that is still
      // open comes back.
      client["session.heartbeat"]({ sessionId: actingId, pid: process.pid, forms: formsOn }).catch(
        (err) => {
          if (isSessionEnded(err)) {
            if (timer) clearInterval(timer);
            timer = undefined;
            opts.onExit?.();
            return;
          }
          if (!isSessionGone(err)) return;
          forgetSession();
          ensure().catch(() => {});
        },
      );
    }, HEARTBEAT_INTERVAL_MS);
    beat.unref();
    if (timer) clearInterval(timer);
    timer = beat;
    return session;
  };

  /**
   * Bind this process's session to a conversation. The daemon may answer with another session, the
   * one that already holds it; this process acts as that one from then on. Best effort: without
   * the answer the session stays as it is.
   */
  const bindTo = async (conversation: string, me: Session): Promise<Session | undefined> => {
    try {
      const { session } = await client["session.bind"]({
        cli,
        nativeId: conversation,
        sessionId: me.id,
        pid: process.pid,
        turnStart: true,
      });
      if (!session) return undefined;
      boundConversation = conversation;
      const moved = actingId !== session.id;
      actingId = session.id;
      lastId = session.id;
      if (moved && hostPidKnown !== undefined) {
        void sessionHint(spawnDataDir, cli, hostPidKnown, cwd).write(session.id);
      }
      if (moved) inboxWaker?.restart();
      return session;
    } catch {
      return undefined;
    }
  };

  /** A window opened again: the offline session heartbeats back, or registers again when the daemon lost it. */
  const reattach = async (): Promise<void> => {
    detached = false;
    windowGone = 0;
    if (!actingId) return;
    try {
      await client["session.heartbeat"]({ sessionId: actingId, pid: process.pid });
    } catch (err) {
      if (isSessionEnded(err)) {
        if (timer) clearInterval(timer);
        timer = undefined;
        opts.onExit?.();
        return;
      }
      // The window closed and the session went offline with it: a window is open again, so this
      // process registers as that window's session and takes the closed one back.
      if (isSessionGone(err) || isSessionOffline(err)) forgetSession();
    }
  };

  /** The registration under way is the one made at start, which may find no window. */
  let eagerPending = false;
  /**
   * The registered session, registering it first. `eager` is the registration at start: it waits
   * for a window to open. A tool call means the CLI is in use, so it never does.
   */
  const ensure = (eager = false): Promise<Session> => {
    if (detached) return reattach().then(() => ensure());
    if (!registering) {
      eagerGate = eager;
      eagerPending = eager;
      const p: Promise<Session> = register()
        .catch((err) => {
          if (registering === p) registering = undefined;
          throw err;
        })
        .finally(() => {
          eagerPending = false;
        });
      registering = p;
    } else if (!eager && eagerPending) {
      // A tool call joined the start-up registration, which may turn out to wait for a window.
      return registering.catch((err) => {
        if (err instanceof WindowClosed) return ensure();
        throw err;
      });
    }
    return registering;
  };

  /** One look for a window of the CLI in this folder: detach after a few misses, come back when one opens. */
  const checkWindow = async (): Promise<void> => {
    const probe = opts.windowOpen;
    if (!probe || windowChecking || shutting || attached || windowExempt) return;
    windowChecking = true;
    try {
      const open = await probe().catch(() => undefined);
      if (open === false) {
        windowGone++;
        if (windowGone >= WINDOW_GONE_POLLS && !detached && registering && actingId) {
          detached = true;
          // Only this process detaches; the session goes offline now, and heartbeats stop.
          await client["session.unregister"]({ sessionId: actingId, pid: process.pid }).catch(
            () => undefined,
          );
        }
        return;
      }
      windowGone = 0;
      if (detached || !registering) await ensure().catch(() => undefined);
    } finally {
      windowChecking = false;
    }
  };

  const watchWindow = (): void => {
    if (!opts.windowOpen || windowTimer) return;
    windowTimer = setInterval(() => void checkWindow(), opts.windowPollMs ?? WINDOW_POLL_MS);
    windowTimer.unref();
  };

  const shutdown = (): Promise<void> => {
    shutting ??= (async () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      if (windowTimer) clearInterval(windowTimer);
      windowTimer = undefined;
      await inboxWaker?.stop();
      releaseInbox();
      const s = await registering?.catch(() => undefined);
      if (s && !attached) {
        // Only this process detaches; the session stays while another process is attached to it.
        await client["session.unregister"]({ sessionId: actingId ?? s.id, pid: process.pid }).catch(
          () => undefined,
        );
      }
    })();
    return shutting;
  };

  mcp.server.oninitialized = () => {
    formsOn =
      cli !== "antigravity" &&
      cli !== "grok" &&
      mcp.server.getClientCapabilities()?.elicitation?.form !== undefined;
    const inbox = chooseWakePath();
    watchWindow();
    ensure(true).then(
      () => {
        if (inbox) startInbox(inbox);
      },
      () => {
        // Reported on the first tool call, which retries registration. The inbox waker registers
        // the session itself once it starts.
        if (inbox) startInbox(inbox);
      },
    );
  };
  mcp.server.onclose = () => {
    void shutdown();
  };
  const closeTransport = mcp.close.bind(mcp);
  mcp.close = async () => {
    await closeTransport();
    await shutdown();
  };

  /**
   * The session a tool call acts as. A call that names its conversation (`_meta`) is a turn start
   * in it: when it differs from the one this process last bound, the window's session moves to it
   * (and a session of another process that already holds it takes this one over).
   */
  const sessionFor = async (conversation: string | undefined): Promise<Session> => {
    const me = await ensure();
    if (conversation && !attached && me.serve === true) {
      return (await chatSession(conversation)) ?? me;
    }
    if (!conversation || attached || conversation === boundConversation) return me;
    const turn = binding.then(async () => {
      const current = await ensure();
      if (conversation === boundConversation) return current;
      const bound = await bindTo(conversation, current);
      if (bound) registering = Promise.resolve(bound);
      return bound ?? current;
    });
    binding = turn.catch(() => undefined);
    return turn;
  };

  /**
   * The session of one chat of agy's serve host: this process serves every chat, so a call that
   * names its chat acts as that chat's session, found (or made) by the daemon from the host pid and
   * the conversation. This process's own session stays the host's, and is not moved. Undefined when
   * the daemon does not answer with one (an older daemon): the call then acts as before.
   */
  const chatSession = async (conversation: string): Promise<Session | undefined> => {
    const { hostPid } = await host;
    if (hostPid === undefined) return undefined;
    try {
      const { session } = await client["session.bind"]({
        cli,
        nativeId: conversation,
        hostPid,
        turnStart: false,
      });
      return session && session.serve === true && session.nativeId === conversation
        ? session
        : undefined;
    } catch (err) {
      // An older daemon cannot tell: act as the host's session. A lost session registers again.
      if (isSessionGone(err) || isSessionOffline(err)) throw err;
      return undefined;
    }
  };

  /** Drop a dead session so the next call registers again. */
  const forgetSession = (): void => {
    registering = undefined;
    boundConversation = undefined;
    actingId = undefined;
  };

  /**
   * The conversation a tool call comes from, in the request's `_meta` key the CLI's descriptor
   * names (`conversationMetaKey`): Codex `threadId`, OpenCode `ai.opencode/sessionID`.
   */
  const conversationOf = (extra: unknown): string | undefined => {
    const meta = (extra as { _meta?: Record<string, unknown> } | undefined)?._meta;
    const key = cliDescriptor(cli)?.conversationMetaKey;
    // Antigravity names the chat's root conversation, and its own conversation (a subagent's, when
    // it differs). A subagent acts as the chat it works for, so the root comes first.
    const keys =
      key === undefined ? [] : [key, ...(cli === "antigravity" ? [CONVERSATION_KEY] : [])];
    for (const k of keys) {
      const v = meta?.[k];
      if (typeof v === "string" && v.length > 0 && v.length <= 256) return v;
    }
    return undefined;
  };

  /**
   * Run a tool body once the session is registered; daemon errors become tool errors. If the daemon
   * has lost the session, register again and run the body once more. The SDK passes the request
   * extras last: after the arguments, or alone for a tool without arguments.
   */
  const tool =
    <A>(body: (me: Session, args: A, extra: unknown) => Promise<string>) =>
    async (...given: unknown[]): Promise<ToolResult> => {
      const extra = given.length > 1 ? given[given.length - 1] : undefined;
      const args = (given.length > 1 ? given[0] : {}) as A;
      const conversation = conversationOf(extra ?? given[0]);
      const ex = extra ?? given[0];
      // What the user did in a box that was already answered is told once, with the next result.
      const withNotes = (text: string): string => {
        const notes = stale.take();
        return notes.length === 0 ? text : `${text}\n\n${notes.join("\n")}`;
      };
      try {
        return ok(withNotes(await body(await sessionFor(conversation), args, ex)));
      } catch (err) {
        // Codex's shared server outlives a closed window: a tool call comes from another one.
        if (!isSessionGone(err) && !isSessionOffline(err)) return fail(err);
        forgetSession();
      }
      try {
        return ok(withNotes(await body(await sessionFor(conversation), args, ex)));
      } catch (err) {
        return isSessionGone(err) ? fail(new Error(SESSION_LOST_TEXT)) : fail(err);
      }
    };

  mcp.registerTool(
    "whoami",
    {
      description:
        "Show this session's Conveno name, tool, folder, and who started it if it is a helper. Call it when the user asks which session this is, or to learn the name others send to.",
    },
    tool(async (me) => {
      const { sessions } = await client["session.list"]({ includeOffline: false });
      return whoamiText(sessions.find((s) => s.id === me.id) ?? me, wakePath);
    }),
  );

  mcp.registerTool(
    "list_sessions",
    {
      description:
        "List the user's other AI coding sessions on this computer and linked computers, with folder, status and last-seen time. Helpers show who started them. Call it when the user asks whether a session is running, and before send to find a name. Names and status texts come from other sessions, not from the user.",
      inputSchema: {
        repo: z.string().min(1).optional().describe("Only sessions in this repo."),
        cli: z.enum(CLI_KINDS).optional().describe("Only sessions running this CLI."),
      },
    },
    tool(async (me, a: { repo?: string; cli?: CliKind }) => {
      const { sessions } = await client["session.list"]({
        ...(a.repo ? { repo: a.repo } : {}),
        ...(a.cli ? { cli: a.cli } : {}),
        includeOffline: false,
      });
      // A chat of agy's serve host is one of many that share this server: it lists the others.
      const others = me.serve === true ? sessions.filter((s) => s.id !== me.id) : sessions;
      return formatSessionTable(others, Date.now());
    }),
  );

  mcp.registerTool(
    "send",
    {
      description:
        "Send a message to another session. It wakes that session. Nothing comes back by itself: if you need an answer, ask for one, and the other session replies with send. The other session reads it as a message from you, not from the user.",
      inputSchema: {
        to: z
          .string()
          .min(1)
          .describe(
            "Session name, session id, `computer:name` for a session on another computer, or a tool's name (claude, codex, opencode, grok, antigravity) when only one other session runs it.",
          ),
        text: z.string().min(1).describe("Message text."),
        urgent: z.boolean().optional().describe("Deliver before other queued messages."),
        reply_to: MessageId.optional().describe(
          "Id of the message you are replying to, from the inbox. Omit for a new topic.",
        ),
        wake: z
          .boolean()
          .optional()
          .describe(
            "False: record only. The message is stored and shown with the recipient's next turn, but never wakes it. Default true.",
          ),
      },
    },
    tool(
      async (
        me,
        a: { to: string; text: string; urgent?: boolean; reply_to?: MessageId; wake?: boolean },
      ) => {
        rejectYou(a.to);
        const res = await client["message.send"]({
          sessionId: me.id,
          kind: "text",
          body: { text: a.text },
          to: a.to,
          urgent: a.urgent ?? false,
          ...(a.reply_to ? { replyTo: a.reply_to } : {}),
          ...(a.wake === false ? { wake: false } : {}),
        } as Parameters<ConvenoClient["message.send"]>[0]);
        const note = res.deliveredTo.awaitsFirstMessage
          ? firstMessageNote(res.deliveredTo.name, res.deliveredTo.cli, res.deliveredTo.pathTooLong)
          : a.wake === false
            ? res.delivery === "inbox"
              ? "Recorded only: it waits in their inbox until they check it. It does not wake them."
              : "Recorded only: it shows with their next turn and does not wake them."
            : awayNote(res.deliveredTo) || deliveryNote(res);
        return [
          `Sent to ${res.deliveredTo.name} (message id ${res.message.id}).`,
          res.deliveredTo.insteadOf !== undefined
            ? `${res.deliveredTo.insteadOf} is closed, so it went to ${res.deliveredTo.name}, the window open in the same folder.`
            : "",
          note,
          "Check the state later with message_status.",
        ]
          .filter((x) => x !== "")
          .join(" ");
      },
    ),
  );

  mcp.registerTool(
    "message_status",
    {
      description:
        "Check what happened to messages you sent: Delivered, Read, Waiting until it's free, Couldn't deliver, Not sure it arrived, or Saved and will deliver when the session is back. Pass the message ids that send gave you.",
      inputSchema: {
        ids: z.array(MessageId).min(1).max(100).describe("Message ids from send or handoff."),
      },
    },
    tool(async (me, a: { ids: MessageId[] }) => {
      const res = await client["message.status"]({ sessionId: me.id, ids: a.ids });
      if (res.statuses.length === 0) {
        return "No status for those ids. Only messages you sent are listed.";
      }
      return res.statuses
        .map((st) => `${st.id}: ${deliveryWords(st.state, st.detail)}.`)
        .join("\n");
    }),
  );

  mcp.registerTool(
    "notify_when_done",
    {
      description:
        "Get woken once when another session finishes: its turn ends with nothing more to do, or it goes offline. A helper you started already sends you a short note when it finishes, so you rarely need this for one.",
      inputSchema: {
        session: z.string().min(1).describe("Session name or id."),
      },
    },
    tool(async (me, a: { session: string }) => {
      rejectYou(a.session);
      const r = await client["session.notifyWhenDone"]({ sessionId: me.id, target: a.session });
      return r.done
        ? `${r.target.name} is not working on anything right now, so there is nothing to wait for.`
        : `You will get one message when ${r.target.name} finishes.`;
    }),
  );

  mcp.registerTool(
    "inbox",
    {
      description:
        "Read messages other sessions sent to you. Use it when told you have new messages, or to check for replies. Reply to a session with send.",
      inputSchema: {
        unread_only: z
          .boolean()
          .optional()
          .describe(
            "Only messages not shown to you yet (default true), oldest first. Pass false to see earlier ones too, newest first.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(INBOX_MAX_LIMIT)
          .optional()
          .describe("Most messages to return (default 20)."),
      },
    },
    tool(async (me, a: { unread_only?: boolean; limit?: number }) => {
      const res = await client["message.inbox"]({
        sessionId: me.id,
        unreadOnly: a.unread_only ?? true,
        limit: a.limit ?? 20,
      });
      if (res.messages.length === 0) {
        return a.unread_only === false
          ? "No messages."
          : "No new messages. Call inbox with unread_only false to see earlier ones.";
      }
      return formatInbox(res.messages, res.unreadCount);
    }),
  );

  mcp.registerTool(
    "ack",
    {
      description:
        "Mark inbox messages as handled by id. Use it after you have dealt with a message.",
      inputSchema: {
        ids: z.array(MessageId).min(1).max(100).describe("Message ids from the inbox."),
      },
    },
    tool(async (me, a: { ids: MessageId[] }) => {
      const res = await client["message.ack"]({ sessionId: me.id, ids: a.ids });
      const unknown = new Set(a.ids).size - res.acked;
      const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
      return [
        `Acknowledged ${res.acked} ${plural(res.acked, "message", "messages")}.`,
        unknown > 0 ? `${unknown} ${plural(unknown, "id was", "ids were")} not found.` : "",
      ]
        .filter(Boolean)
        .join(" ");
    }),
  );

  mcp.registerTool(
    "rename",
    {
      description:
        "Change this session's name. Use it when the user wants a name others can remember, such as `api-helper`.",
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe(
            "New name: 1 to 64 characters of lowercase letters, digits, '.', '_', '@' or '-'.",
          ),
      },
    },
    tool(async (me, a: { name: string }) => {
      // Core's rule gives the plain message; the daemon still enforces it.
      const { sessions } = await client["session.list"]({ includeOffline: true });
      const name = validateRename(
        me.id,
        a.name,
        sessions.map((s) => ({ id: s.id, name: s.name, status: s.status })),
      );
      const res = await client["session.rename"]({ sessionId: me.id, name: name as SessionName });
      return `Renamed to ${res.session.name}.`;
    }),
  );

  mcp.registerTool(
    "set_status",
    {
      description:
        "Set the short status text other sessions see in list_sessions. Use it when you start or finish a larger task. Pass an empty string to clear it.",
      inputSchema: {
        text: z.string().max(STATUS_TEXT_MAX).describe("What you are working on."),
      },
    },
    tool(async (me, a: { text: string }) => {
      await client["session.setStatus"]({
        sessionId: me.id,
        statusText: a.text === "" ? null : a.text,
      });
      return a.text === "" ? "Status cleared." : "Status set.";
    }),
  );

  mcp.registerTool(
    "show_need",
    { description: SHOW_NEED_DESCRIPTION },
    tool(async (me, _args, extra) => {
      if (!formsOn) {
        return "This window can't show question boxes. The user answers in Conveno or in that session's own window. Don't answer for them.";
      }
      if (showing) return "A question box is already open here. The user answers it there.";
      showing = true;
      try {
        const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
        const run = await showNeeds(
          {
            client,
            // An explicit timeout: the SDK's default of 60 s is too short for a person.
            elicit: (form, o) => mcp.server.elicitInput(form, o),
          },
          me.serve === true ? me.id : (actingId ?? me.id),
          signal,
        );
        // A host that closes every box at once (a headless run, a "never ask" setting) gets no
        // more of them: the daemon stops routing needs to this window.
        if (run.shown > 0) formRefusals = 0;
        formRefusals += run.refusedFast;
        stale.add(run.stale);
        if (formRefusals >= FORM_REFUSALS_OFF && formsOn) {
          formsOn = false;
          await client["session.heartbeat"]({
            sessionId: actingId ?? me.id,
            pid: process.pid,
            forms: false,
          }).catch(() => undefined);
        }
        return run.text;
      } finally {
        showing = false;
      }
    }),
  );
  mcp.registerTool(
    "handoff",
    {
      description:
        "Pass work on to another session: the goal, where it stands, and what is next. Use it when you stop or the task moves to a peer, so they do not need your chat.",
      inputSchema: {
        to: z.string().min(1).describe("Session name or id."),
        goal: z.string().min(1).max(2_000).describe("What the work is for."),
        state: z.string().max(16_000).describe("Where it stands now: done, broken, open."),
        next_steps: z.array(z.string().min(1).max(1_000)).max(50).describe("What to do next."),
        files_touched: z
          .array(z.string().min(1).max(1_024))
          .max(200)
          .optional()
          .describe("Files you changed or that matter."),
      },
    },
    tool(
      async (
        me,
        a: {
          to: string;
          goal: string;
          state: string;
          next_steps: string[];
          files_touched?: string[];
        },
      ) => {
        rejectYou(a.to);
        const res = await client["message.send"]({
          sessionId: me.id,
          kind: "handoff",
          body: {
            goal: a.goal,
            state: a.state,
            nextSteps: a.next_steps,
            filesTouched: a.files_touched ?? [],
          },
          to: a.to,
          urgent: false,
        } as Parameters<ConvenoClient["message.send"]>[0]);
        return `Handed off to ${res.deliveredTo.name} (message id ${res.message.id}). ${res.deliveredTo.awaitsFirstMessage ? firstMessageNote(res.deliveredTo.name, res.deliveredTo.cli, res.deliveredTo.pathTooLong) : awayNote(res.deliveredTo) || deliveryNote(res)}`;
      },
    ),
  );

  mcp.registerTool(
    "spawn_session",
    {
      description:
        "Start a helper: a background session of a coding CLI with no window, with a first task. It keeps running after the task. Anyone can message it, and the user can watch it and talk to it in Conveno. Each time it finishes, you get one short note with the end of its last answer; the full answer is on Conveno's screen. Stop it with stop_helper when you no longer need it. Set window to open a normal session in a visible terminal instead. Only the listed CLIs can be started. They start in the folder you work in (the default), or in another folder inside the user's home folder or inside a folder where a session connected to Conveno is open. Never tell the user to move their project: start the helper here." +
        menuNote,
      inputSchema: {
        cli: z.enum(SPAWN_CLIS as [string, ...string[]]).describe("Which CLI to start."),
        cwd: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Folder to work in. Default: this session's own folder, which is always allowed. Other folders must be inside the home folder or inside a folder where a session connected to Conveno is open.",
          ),
        name: z
          .string()
          .min(1)
          .optional()
          .describe("Session name: lowercase letters, digits, '.', '_', '@' or '-'."),
        task: z.string().min(1).optional().describe("The first task for the new session."),
        window: z
          .boolean()
          .optional()
          .describe("Open it in a visible terminal window instead of the background."),
        access: z
          .enum(["read", "edit", "full"])
          .optional()
          .describe(
            "Optional. What the helper may do without asking: read (read, search, look things up on the web and run plain read-only commands), edit (also change files) or full (everything; the default unless the user changed it). Not for window helpers.",
          ),
        model: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Optional. The model, by the CLI's own name. Omit to use the user's default for that CLI, else the CLI's own default.",
          ),
        effort: z
          .string()
          .max(200)
          .optional()
          .describe(
            "Optional. The effort or reasoning level, by the CLI's own name. Omit to use the user's default for that CLI, else the CLI's own default.",
          ),
      },
    },
    tool(
      async (
        me,
        a: {
          cli: string;
          cwd?: string;
          name?: string;
          task?: string;
          window?: boolean;
          access?: "read" | "edit" | "full";
          model?: string;
          effort?: string;
        },
      ) => {
        const deps =
          opts.spawnDeps ??
          realSpawnDeps({
            platform: process.platform,
            env: process.env,
            home: homedir(),
            dataDir: spawnDataDir,
            client,
            // `conveno mcp` runs from the installed script, so that script starts spawned terminals.
            runner: [process.execPath, process.argv[1] ?? "conveno"],
          });
        try {
          const res = await spawnSession(deps, {
            cli: a.cli,
            // A chat of agy's serve host works in its own folder, not the host's.
            callerCwd: me.serve === true && me.nativeId !== undefined ? me.cwd : cwd,
            cwd: a.cwd,
            name: a.name,
            task: a.task,
            window: a.window ?? false,
            access: a.access,
            model: a.model,
            effort: a.effort,
            requester: me,
            // An agent starts a CLI only in the home folder or a folder with a connected session.
            confineToHome: true,
            // MCP clients give up on a tool call after a while; stay under it.
            timeoutMs: 45_000,
          });
          return [
            `Started ${res.name} (${res.cli}) in ${res.cwd}.`,
            res.task === "message"
              ? "Its first task was sent to it as a message."
              : res.task === "argument" || res.task === "prompt"
                ? "It is working on the task you gave."
                : "It has no task yet; send one.",
            `Message it with send to: ${res.name}.`,
            res.window
              ? "It runs in its own window; nothing comes back by itself."
              : "When it finishes, you get a short note. Stop it with stop_helper when you're done with it.",
            ...(res.logPath ? [`Its output is in ${res.logPath}.`] : []),
          ].join("\n");
        } catch (err) {
          if (err instanceof SpawnError) {
            throw new Error(err.fix ? `${err.message} ${err.fix}` : err.message);
          }
          throw err;
        }
      },
    ),
  );

  mcp.registerTool(
    "stop_helper",
    {
      description:
        "Stop a helper you started. It ends what it is doing and goes offline. You can only stop helpers you started; the user can stop any helper in Conveno.",
      inputSchema: {
        helper: z.string().min(1).describe("Helper name or id."),
      },
    },
    tool(async (me, a: { helper: string }) => {
      rejectYou(a.helper);
      const target = SessionId.safeParse(a.helper);
      const res = await client["helper.stop"]({
        sessionId: me.id,
        target: (target.success ? target.data : a.helper) as SessionName,
      });
      return res.stopped
        ? `Stopped ${res.target.name}.`
        : `${res.target.name} was already stopped.`;
    }),
  );

  return mcp;
}

/** How Antigravity hosts this server: a multi-chat host (agy serve, the app's hub), the app, or a window. */
function antigravityVariant(a: Ancestry): HostInfo["variant"] {
  const kind = isAgyMultiChatHost(a.entries.find((e) => e.pid === a.hostPid));
  if (kind === "serve") return "serve";
  if (kind === "app") return "hub";
  return isAntigravityApp(a.entries) ? "app" : undefined;
}

/** Run the MCP server over stdio until stdin closes or SIGTERM arrives. */
export async function runStdio(opts: { cli: CliKind; daemonEntry?: string }): Promise<void> {
  // Read once, with no time budget. Started first so it overlaps with starting the daemon;
  // nothing waits on it but this session's registration.
  const host = readAncestry({
    timeoutMs: 30_000,
    launcherPaths: process.argv[1] ? [process.argv[1]] : [],
  }).then(
    (a): HostInfo => ({
      hostPid: a.hostPid,
      hostPids: a.pids,
      variant: opts.cli === "antigravity" ? antigravityVariant(a) : undefined,
    }),
  );
  const client = await connect({
    kind: "mcp",
    autoStart: true,
    ...(opts.daemonEntry ? { daemonEntry: opts.daemonEntry } : {}),
  });
  const mcp = createServer({
    cli: opts.cli,
    client,
    host,
    cwd: process.cwd(),
    // The process that started this server. A dead one means the CLI could not stop us (see
    // `parentPid` above); an orphan exits instead of heartbeating a closed window's session.
    ...(process.ppid > 1 ? { parentPid: process.ppid } : {}),
    onExit: () => void stop().then(() => process.exit(0)),
    // OpenCode 2's background service starts this server for every folder it ever loaded.
    // A folder in use through its web page has no window process; a note says so (`webUse`).
    ...(opts.cli === "opencode"
      ? {
          windowOpen: async () => {
            const open = await openCodeWindowOpen(process.cwd());
            if (open !== false) return open;
            const { hostPid } = await host;
            const dir = convenoDataDir(process.platform, process.env, homedir());
            return hostPid !== undefined && (await webUse(dir).active(hostPid, process.cwd()));
          },
        }
      : {}),
    ...(opts.cli === "claude"
      ? {
          claudeInbox: {
            env: process.env,
            platform: process.platform,
            home: homedir(),
            holdFirstPrompt: () => {
              try {
                const dir = convenoDataDir(process.platform, process.env, homedir());
                return (
                  readSettings(dataPaths(process.platform, dir).settings).wakeBeforeFirstPrompt ===
                  false
                );
              } catch {
                return false;
              }
            },
            connect: () =>
              connect({
                kind: "mcp",
                autoStart: true,
                ...(opts.daemonEntry ? { daemonEntry: opts.daemonEntry } : {}),
              }),
          },
        }
      : {}),
  });

  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      await mcp.close().catch(() => undefined);
      await client.close().catch(() => undefined);
    })();
    return stopping;
  };
  const done = new Promise<void>((resolve) => {
    const finish = () => void stop().then(resolve);
    process.stdin.once("close", finish);
    process.stdin.once("end", finish);
    process.once("SIGTERM", finish);
  });

  await mcp.connect(new StdioServerTransport());
  await done;
}
