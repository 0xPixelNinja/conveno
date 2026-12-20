import { z } from "zod";
import { DeviceId, SessionId } from "./ids.js";
import { NEEDS_MAX_PER_SESSION, NeedsYou } from "./needs-you.js";
import {
  CliKind,
  DeliveryTier,
  IsoTimestamp,
  RemoteSessionName,
  SessionName,
  SessionStatus,
  Sha256Hex,
} from "./primitives.js";

export const STATUS_TEXT_MAX = 200;

/** Longest `Session.wakeIssue`. */
export const WAKE_ISSUE_MAX = 200;

/** Longest CLI-side session id (`Session.nativeId`). */
export const NATIVE_ID_MAX = 256;

/** Longest ancestor chain a session registers or a hook looks up. */
export const HOST_PIDS_MAX = 8;

/** An ancestor chain of process ids, nearest first. */
export const HostPids = z.array(z.number().int().positive()).min(1).max(HOST_PIDS_MAX);
export type HostPids = z.infer<typeof HostPids>;

export const RepoInfo = z.object({
  /** Absolute path of the repository root on the session's device. */
  root: z.string().min(1),
  /** SHA-256 of the normalised `origin` URL; lets sessions on different machines match repos without exposing the URL. */
  remoteUrlHash: Sha256Hex.optional(),
});
export type RepoInfo = z.infer<typeof RepoInfo>;

/**
 * A client of a CLI that is not the CLI itself: `app` is the Antigravity desktop app, which shares
 * agy's settings and so loads Conveno the same way. `serve` is `agy remote-control serve`, one
 * process that holds many chats: its MCP session (hidden) and one session per chat carry it.
 * `hub` is the same shape in the desktop app (one language server, one MCP server, many chats).
 * `hub` is only stored and sent to the daemon: a listed Session shows it as `app` and `serve`.
 */
export const SessionVariant = z.enum(["app", "serve", "hub"]);
export type SessionVariant = z.infer<typeof SessionVariant>;

export const Session = z.object({
  id: SessionId,
  /** `<device>:<name>` for a session on another device (`remote`). */
  name: z.union([SessionName, RemoteSessionName]),
  cli: CliKind,
  cliVersion: z.string().min(1).max(64).optional(),
  /** The model and effort a background helper runs on (`sonnet · high`), when known. Not stored. */
  model: z.string().min(1).max(200).optional(),
  /** Set when the session is a desktop app of `cli` rather than the CLI. Screens say "Antigravity app". */
  variant: z.literal("app").optional(),
  /**
   * A session of a host that holds many chats: agy's `remote-control serve` (`variant: "serve"` in
   * the store) or the desktop app (`hub`, listed with `variant: "app"` too): its hidden MCP
   * session or one of its chats. A field of its own, not a variant value, so clients older than
   * 0.2.8 (which know only `app`) still read the list.
   */
  serve: z.literal(true).optional(),
  deviceId: DeviceId,
  cwd: z.string().min(1),
  repo: RepoInfo.optional(),
  /** PID of the MCP server process. */
  pid: z.number().int().positive().optional(),
  /**
   * The CLI process hosting the session: the first ancestor of the MCP server that is not part of
   * launching Conveno (a `conveno.cmd` shim's cmd.exe, a shell running `conveno mcp`, node running
   * our bin script). Hooks find their session by exact equality with it.
   */
  hostPid: z.number().int().positive().optional(),
  /** The MCP server's raw ancestor chain, nearest first, at most `HOST_PIDS_MAX`. Diagnostic. */
  hostPids: HostPids.optional(),
  status: SessionStatus,
  /**
   * The session missed its heartbeats since then, but its host process may still be alive (a busy
   * CLI, a computer that slept). Nothing changes for an away session: it keeps its mail, its questions and its permission requests, and messages to it are kept. Absent: present.
   */
  awaySince: IsoTimestamp.optional(),
  statusText: z.string().max(STATUS_TEXT_MAX).optional(),
  deliveryTier: DeliveryTier,
  /** A background session with no window, run over ACP. The dashboard calls it a helper. */
  helper: z.literal(true).optional(),
  /**
   * The session that started this one with `spawn_session`. Fixed for life; it follows only a
   * merge of that session (an alias). Absent when the person started it (dashboard, `conveno spawn`).
   */
  startedBy: SessionId.optional(),
  /** `startedBy`'s name now, while that session still exists. Set by the daemon, not stored. */
  startedByName: z.union([SessionName, RemoteSessionName]).optional(),
  /**
   * On a session of another computer only: it waits for the person there. What it asks stays on
   * that computer.
   */
  waitingForYou: z.literal(true).optional(),
  /** Started by `conveno spawn` or `spawn_session`, by a person or a session. `startedBy` names the session, if any. */
  spawned: z.boolean().default(false),
  spawnDepth: z.number().int().min(0),
  /** Messages queued for this session that it has not been shown yet. */
  unreadCount: z.number().int().min(0).optional(),
  /** How many of the unread messages were sent as "record only" (`wake: false`): they wake no one. */
  unreadQuiet: z.number().int().min(0).optional(),
  startedAt: IsoTimestamp,
  lastSeenAt: IsoTimestamp,
  /** When the session last sent a message. Absent until it has sent one. */
  lastSentAt: IsoTimestamp.optional(),
  /**
   * The CLI's own id for this session (Codex's thread id), set by its hooks with
   * `session.setNative`. Hooks of a CLI that runs many sessions in one process find theirs by it.
   */
  nativeId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
  /**
   * Can something wake this session when it is idle right now (a connected listener, relay or
   * watcher, a daemon waker with a conversation to wake, or an ACP host)? False: a message waits
   * until the user's next prompt. Absent on a daemon or device that does not report it.
   */
  wakeable: z.boolean().optional(),
  /**
   * Why the session cannot be woken right now although it could be (its wake's route went stale:
   * the CLI's server moved, refused, or rejected the token). Set only while `wakeable` is false;
   * the next turn end tries again. Absent from older daemons.
   */
  wakeIssue: z.string().min(1).max(WAKE_ISSUE_MAX).optional(),
  /**
   * An Antigravity window that has not had its first turn yet: it cannot be woken before the
   * person types its first message, so messages to it wait until then. Absent otherwise.
   */
  awaitsFirstMessage: z.literal(true).optional(),
  /**
   * What the session is waiting on the person for, oldest first: a permission or a question.
   * Absent or empty: nothing. Kept across a daemon restart, except a permission request's.
   */
  needsYou: z.array(NeedsYou).max(NEEDS_MAX_PER_SESSION).optional(),
  /**
   * Conveno stopped waking this session by itself, and why: `quick_wakes` (Claude Code would
   * stop taking wakes after 8 quick ones in a row), `chain` (too many automatic turns with no
   * person in between) or `hourly` (the automatic-turn limit per hour). Messages wait for the next
   * prompt the person types, or a message they send it. Cleared when the person types; `hourly`
   * also when the hour has room again. Not stored.
   */
  wakeStopped: z
    .object({ reason: z.enum(["quick_wakes", "chain", "hourly"]), since: IsoTimestamp })
    .optional(),
  /** Set on sessions of the owner's other devices, reached through the relay. */
  remote: z.literal(true).optional(),
  /** Display name of the device a remote session runs on. */
  deviceName: z.string().min(1).max(64).optional(),
});
export type Session = z.infer<typeof Session>;
