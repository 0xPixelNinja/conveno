import { z } from "zod";
import { MessageId, SessionId } from "./ids.js";
import {
  HandoffContent,
  Message,
  messageEnvelopeShape,
  Recipient,
  SystemContent,
  TextBody,
  TextContent,
  TurnOutcome,
} from "./message.js";
import {
  DeliveryState,
  deliveryIpcMethods,
  NeedAnswer,
  NeedAnsweredVia,
  needsIpcMethods,
} from "./needs-you.js";
import {
  CliKind,
  DeliveryTier,
  IsoTimestamp,
  OWNER_ALIAS,
  RemoteSessionName,
  SessionName,
  SessionNameInput,
  SessionStatus,
  Sha256Hex,
} from "./primitives.js";
import { LinkRequest, relayIpcMethods } from "./relay-ipc.js";
import type { RpcErrorObject } from "./rpc.js";
import { makeError, RpcErrorCode, RpcId, RpcRequestEnvelope } from "./rpc.js";
import {
  HostPids,
  NATIVE_ID_MAX,
  RepoInfo,
  Session,
  SessionVariant,
  STATUS_TEXT_MAX,
} from "./session.js";
import { PROTOCOL_VERSION } from "./version.js";

/* ---------- handshake ---------- */

export const CLIENT_KINDS = ["mcp", "cli", "adapter"] as const;
export const ClientKind = z.enum(CLIENT_KINDS);
export type ClientKind = z.infer<typeof ClientKind>;

const Hex32 = z.string().regex(/^[0-9a-f]{64}$/, "expected 32 bytes as lowercase hex");

const HelloParams = z.object({
  protocolVersion: z.string().min(1),
  client: ClientKind,
  /** 32 random bytes, hex. The daemon proves it knows the token by signing this. */
  nonce: Hex32,
  /** The client's own environment has usage data switched off. Absent from older clients. */
  usageOff: z.boolean().optional(),
});
const HelloResult = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  daemonVersion: z.string().min(1),
  /**
   * Random per daemon process: a new value means the daemon restarted and lost what it kept only
   * in memory (the windows' wakes it ran, `wake.host`). Absent from older daemons.
   */
  instance: z.string().min(1).max(64).optional(),
  /** When this daemon process started, as an ISO time. Absent from older daemons. */
  startedAt: z.string().min(1).max(40).optional(),
  /** `HMAC-SHA256(token, "conveno/1 daemon " + nonce)`, hex. */
  proof: Sha256Hex,
  /** 32 random bytes, hex. The client signs this in `auth`. */
  challenge: Hex32,
});
const AuthParams = z.object({
  /** `HMAC-SHA256(token, "conveno/1 client " + challenge)`, hex. */
  proof: Sha256Hex,
});

/* ---------- sessions ---------- */

const sid = { sessionId: SessionId };
const SessionResult = z.object({ session: Session });

/** An absolute path (POSIX, drive or UNC) without control characters. */
const AbsolutePath = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^(?:[A-Za-z]:[\\/]|\\\\|\/)/, "must be an absolute path")
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  .regex(/^[^\u0000-\u001f\u007f]*$/, "must not contain control characters");

const RegisterParams = z.object({
  /** Requested name. If omitted the daemon assigns one such as `claude@repo-1`. */
  name: SessionNameInput.optional(),
  cli: CliKind,
  cliVersion: z.string().min(1).max(64).optional(),
  /** The helper's model and effort as a short label (`sonnet · high`), shown on its card. */
  model: z.string().min(1).max(200).optional(),
  /** The session runs in a desktop app of `cli`. See `Session.variant`. */
  variant: SessionVariant.optional(),
  cwd: z.string().min(1),
  repo: RepoInfo.optional(),
  pid: z.number().int().positive().optional(),
  /** The CLI process hosting the session. See `Session.hostPid`. */
  hostPid: z.number().int().positive().optional(),
  /** The MCP server's raw ancestor chain, nearest first (1 to 8 pids). */
  hostPids: HostPids.optional(),
  /** Set by the MCP or ACP host from the spawn record: the session that asked for this one. */
  startedBy: SessionId.optional(),
  /** The session's MCP server matched a spawn record: a helper, whoever asked for it. */
  spawned: z.boolean().default(false),
  /**
   * A `conveno acp-host` registers the session it drives over the Agent Client Protocol: the
   * session's delivery tier is `acp`, and its host prompts it with waiting messages (section 5.8).
   */
  acp: z.boolean().default(false),
  /**
   * The host can show this MCP server's question boxes (it declared form elicitation, and its
   * version is not known to break them). A helper this session started may show its questions here.
   */
  forms: z.boolean().optional(),
  /**
   * The session this process acted as before (an MCP reconnect, a restarted host) and the CLI's own
   * conversation id. The daemon adopts that row instead of making a new one when it matches: same
   * CLI and computer, and the conversation id, or the id with a dead or equal host and the same
   * folder. The id, name, mail and helpers stay.
   */
  resume: z
    .object({
      sessionId: SessionId.optional(),
      nativeId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
    })
    .optional(),
  /** The first task, given as the first prompt. Kept as a read message from the starter (history only). */
  firstTask: TextBody.shape.text.optional(),
});

const SetStatusParams = z
  .object({
    ...sid,
    status: SessionStatus.optional(),
    /** `null` clears the status line. */
    statusText: z.string().max(STATUS_TEXT_MAX).nullable().optional(),
  })
  .refine((p) => p.status !== undefined || p.statusText !== undefined, {
    message: "provide status and/or statusText",
  });

const ListParams = z.object({
  repo: z.string().min(1).optional(),
  cli: CliKind.optional(),
  /** Also return closed (offline) sessions, kept for their mail (PROTOCOL: Retention). */
  includeOffline: z.boolean().default(false),
});

/* ---------- turns ---------- */

/** Smallest and largest `maxChars` a delivery accepts. */
export const DELIVER_MIN_CHARS = 1_000;
export const DELIVER_MAX_CHARS = 1_000_000;

/**
 * Optional character budget of a delivery: the framed text the caller prints for the handed
 * messages (`formatHookContext` for `message.deliver`, `formatContinuation` for `turn.end` and
 * `turn.wake`) stays within it, and the rest stays queued. A first message that alone is over the
 * budget stays queued too, and comes back as a cut preview that says so (`previewOf`). Omitted:
 * only the byte limit of one response applies.
 */
const maxChars = z.number().int().min(DELIVER_MIN_CHARS).max(DELIVER_MAX_CHARS).optional();

/** Most characters of a final answer `turn.end` takes. */
export const FINAL_TEXT_MAX_CHARS = 200_000;

/** What a turn hook gets back: messages to continue with, if any. */
export const TurnDelivery = z.object({
  /** Messages to put in front of the agent now, marked delivered. Empty means: let the turn end. */
  messages: z.array(Message),
  /** Messages still queued after this answer. */
  remaining: z.number().int().min(0),
});
export type TurnDelivery = z.infer<typeof TurnDelivery>;

/* ---------- messages ---------- */

/** `wake: false` sends "record only": the message is stored, never wakes the recipient. */
const wake = z.boolean().default(true);

const sendShape = {
  ...sid,
  to: messageEnvelopeShape.to,
  urgent: messageEnvelopeShape.urgent,
  replyTo: messageEnvelopeShape.replyTo,
  wake,
};
const SendParams = z.discriminatedUnion("kind", [
  TextContent.extend(sendShape),
  HandoffContent.extend(sendShape),
  SystemContent.extend(sendShape),
]);

/**
 * `deliveredTo.name` is `you` when the message went to the owner, and `<device>:<name>` when it
 * went to a session on another computer.
 */
const SendResult = z.object({
  message: Message,
  delivery: DeliveryTier,
  deliveredTo: z.object({
    id: SessionId,
    name: z.union([SessionName, RemoteSessionName, z.literal(OWNER_ALIAS)]),
    /** `away` or `offline`: the message is kept and handed over when the session is back. */
    presence: z.enum(["here", "away", "offline"]).optional(),
    /** The recipient's tool, when known. */
    cli: CliKind.optional(),
    /** A window nothing can wake yet (Antigravity before its first turn, Grok on Windows before its watcher): the message waits for the person to type there. */
    awaitsFirstMessage: z.literal(true).optional(),
    /** With `awaitsFirstMessage`: Codex's folder path is too long for Conveno to reach its background server. */
    pathTooLong: z.literal(true).optional(),
    /** The recipient is in a turn: the message starts after it. Unset: it starts now. */
    busy: z.literal(true).optional(),
    /**
     * A limit paused the recipient, so the message waits: `chain` (back-and-forth) until the person
     * writes, `hourly` until the hour has room again or the person writes.
     */
    paused: z.enum(["chain", "hourly"]).optional(),
    /** The closed window the sender named: the message went to the open one in its folder instead. */
    insteadOf: SessionName.optional(),
  }),
});

export const INBOX_DEFAULT_LIMIT = 50;
export const INBOX_MAX_LIMIT = 200;
export const RECENT_DEFAULT_LIMIT = 50;
/** Longest text of a `message.recent` entry, in characters. */
export const RECENT_TEXT_MAX = 200;

/** One message between two sessions, as `message.recent` lists it for the app's activity list. */
export const RecentMessage = z.object({
  id: MessageId,
  from: SessionId,
  /** The sender's name when it sent the message (`<device>:<name>` for another machine's). */
  fromName: z.string().max(200).optional(),
  fromCli: CliKind.optional(),
  /** The session that got it. */
  to: SessionId,
  toName: z.string().max(200),
  toCli: CliKind.optional(),
  /** A helper's "finished" note. */
  finished: z.literal(true).optional(),
  /** It was refused, with why when known. */
  refused: z.literal(true).optional(),
  detail: z.string().max(200).optional(),
  /** The first line of the text (or a handoff's goal), one plain line, cut. */
  text: z.string().max(RECENT_TEXT_MAX),
  createdAt: IsoTimestamp,
});
export type RecentMessage = z.infer<typeof RecentMessage>;
export const DELIVER_DEFAULT_LIMIT = 20;
export const ACK_MAX_IDS = 100;

/* ---------- events ---------- */

export const EVENT_NAMES = [
  "message.received",
  "session.updated",
  "needs.answered",
  "message.state",
  "devices.request",
] as const;
export const EventName = z.enum(EVENT_NAMES);
export type EventName = z.infer<typeof EventName>;

/** Method name used for every daemon-to-client event notification. */
export const EVENT_NOTIFICATION_METHOD = "event";

export const EventPayload = z.discriminatedUnion("event", [
  z.object({ event: z.literal("message.received"), data: z.object({ message: Message }) }),
  z.object({
    event: z.literal("session.updated"),
    data: z.object({
      session: Session,
      change: z.enum(["registered", "updated", "unregistered", "offline"]),
    }),
  }),
  // The person answered a need of `sessionId`, on Conveno's screen or in a question box in the
  // starter's window (`via`, and `answeredIn`: the starter's window, when answered in its box). To
  // that session's subscribers (its adapter) and to global subscribers.
  z.object({
    event: z.literal("needs.answered"),
    data: z.object({
      sessionId: SessionId,
      id: z.string().min(1).max(64),
      answer: NeedAnswer,
      via: NeedAnsweredVia.optional(),
      answeredIn: SessionId.optional(),
    }),
  }),
  // A message's delivery state changed to held, refused or unknown (from a report or a daemon
  // wake). To the sender's subscribers and to global subscribers.
  z.object({
    event: z.literal("message.state"),
    data: z.object({
      id: MessageId,
      from: SessionId,
      to: SessionId,
      state: DeliveryState,
      detail: z.string().max(200).optional(),
    }),
  }),
  // A new computer asks to link, or its request changed. To global subscribers.
  z.object({ event: z.literal("devices.request"), data: z.object({ request: LinkRequest }) }),
]);
export type EventPayload = z.infer<typeof EventPayload>;

export const EventNotification = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal(EVENT_NOTIFICATION_METHOD),
  params: EventPayload,
});
export type EventNotification = z.infer<typeof EventNotification>;

export function makeEventNotification(payload: EventPayload): EventNotification {
  return { jsonrpc: "2.0", method: EVENT_NOTIFICATION_METHOD, params: payload };
}

/** In the NotFound message for a heartbeat of a retired session. The MCP server exits on it. */
export const SESSION_ENDED_TEXT = "has ended and will not come back";

/* ---------- method table ---------- */

export const ipcMethods = {
  hello: { params: HelloParams, result: HelloResult },
  auth: { params: AuthParams, result: z.object({ ok: z.literal(true) }) },
  "session.register": { params: RegisterParams, result: SessionResult },
  "session.heartbeat": {
    // `pid`: the MCP process beating. A row can have several attached processes (see
    // `session.register`); a daemon that restarted learns them again from their heartbeats.
    // `model`: an ACP helper's model label, sent again so a daemon that restarted shows it.
    params: z.object({
      ...sid,
      pid: z.number().int().positive().optional(),
      model: z.string().min(1).max(200).optional(),
      /** As in `session.register`, sent again so a daemon that restarted knows it. */
      forms: z.boolean().optional(),
    }),
    result: z.object({ lastSeenAt: IsoTimestamp }),
  },
  // Without `pid` the session is retired: it cannot come back with a heartbeat afterwards (the
  // daemon answers NotFound with `SESSION_ENDED_TEXT`), so a stray MCP process of it cannot keep
  // it online. With `pid`, only that MCP process detaches; the session goes offline when its last attached
  // process is gone. Without it the session goes offline at once.
  "session.unregister": {
    params: z.object({ ...sid, pid: z.number().int().positive().optional() }),
    result: z.object({ ok: z.literal(true) }),
  },
  // Deletes the row and its mail. A window that is still open registers again on its next heartbeat or tool call.
  "session.remove": {
    params: z.object({ ...sid }),
    result: z.object({ ok: z.literal(true) }),
  },
  "session.rename": {
    params: z.object({ ...sid, name: SessionNameInput }),
    result: SessionResult,
  },
  "session.setStatus": { params: SetStatusParams, result: SessionResult },
  "session.byHost": {
    // The hook's own host pid. Matches by equality with an online session's `hostPid`; none or
    // several give null. With `cwd` the sessions that share the pid are narrowed to those whose
    // `cwd` is the same folder (OpenCode 2.x runs every folder in one server process).
    // With `nativeId` (the CLI's own session id, see `session.setNative`) the online session
    // carrying it wins, unless `pid` is not among its host pids and holds a session of its own (the
    // same CLI session resumed in a second terminal): then that own session wins. No online
    // session carrying the id at all gives null.
    params: z.object({
      pid: z.number().int().positive(),
      cwd: z.string().min(1).optional(),
      nativeId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
      /**
       * Also match a session that went offline and is still in its removal grace (the online one
       * first). For a hook that puts messages back as its CLI exits, after the session left.
       */
      includeOffline: z.boolean().optional(),
    }),
    result: z.object({ session: Session.nullable() }),
  },
  // A hook records the CLI's own id for its session (Codex's thread id). One online session holds
  // an id at a time: setting it on one clears it from any other.
  "session.setNative": {
    params: z.object({ ...sid, nativeId: z.string().min(1).max(NATIVE_ID_MAX) }),
    result: SessionResult,
  },
  // Binds a conversation (the CLI's own session id) to the window's session. The caller is an MCP
  // process (`sessionId`) or a hook (`hostPid`, with `cwd` where the CLI shares one host process
  // between folders). The session that already holds `nativeId` wins: an MCP caller with a row of
  // its own is merged into it (its process attached, its mail moved, its row removed).
  // Otherwise the window's session takes the id, but only on a turn start (`turnStart`): a hook
  // of a conversation that is not the window's current one changes nothing and gets null. A turn
  // start for a new conversation also clears a busy state left by the old one.
  // A hook may send `ppid` instead of `hostPid`. When exactly one online session of the CLI holds
  // `nativeId` and (`ppid` is one of its host pids, or this is not a turn start, or it is busy),
  // that session answers with no process walk; a conversation no window could take answers null.
  // Otherwise the answer is `needsHost: true` and the hook asks again with `hostPid`.
  "session.bind": {
    params: z
      .object({
        cli: CliKind,
        nativeId: z.string().min(1).max(NATIVE_ID_MAX),
        sessionId: SessionId.optional(),
        /** The calling MCP process, attached to the surviving session on a merge. */
        pid: z.number().int().positive().optional(),
        hostPid: z.number().int().positive().optional(),
        /**
         * A hook's direct parent pid, in place of `hostPid`, so the hook skips the process walk
         * when the daemon can tell without it. The answer is a session, none, or `needsHost`: the
         * hook then walks and asks again with `hostPid`.
         */
        ppid: z.number().int().positive().optional(),
        cwd: z.string().min(1).optional(),
        turnStart: z.boolean().default(false),
        /**
         * Only a session that already holds `nativeId` answers, whatever process the hook runs
         * under; no window is moved to it and no session takes it. For a hook that only keeps a
         * known conversation armed (OpenCode's re-arm after a restart), so a window on its home
         * screen is never bound to an old one, and for a hook agy's shared server runs for a window.
         */
        holderOnly: z.boolean().optional(),
        /**
         * The folder the conversation works in, when the hook knows it. For a host that serves many
         * conversations (`agy remote-control serve`, a session with variant "serve"): a new
         * conversation's session starts there, and an existing one follows it. Ignored elsewhere.
         */
        workspace: z.string().min(1).optional(),
      })
      .refine((p) => p.sessionId !== undefined || p.hostPid !== undefined || p.ppid !== undefined, {
        message: "provide sessionId, hostPid or ppid",
      }),
    result: z.object({ session: Session.nullable(), needsHost: z.boolean().optional() }),
  },
  // A window of a CLI that can tell windows of one folder apart (OpenCode's terminal app) asks for
  // its own session by the window's process id. The daemon keeps one session per window: the
  // folder's session when no live window holds it yet, else a new one for the folder. Null when the
  // folder has no session online yet (the caller asks again). With `nativeId` the session also
  // follows that conversation, as `session.bind` does with `turnStart`; a conversation another
  // live window holds stays there. In memory: a daemon that restarted learns its windows again
  // from their next call.
  "session.window": {
    params: z.object({
      cli: CliKind,
      cwd: z.string().min(1),
      windowPid: z.number().int().positive(),
      nativeId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
    }),
    result: z.object({ session: Session.nullable() }),
  },
  // A hook of a desktop app session says which workspace the app has open. The daemon moves the
  // row there (cwd, repo, and a name made from the folder unless the user renamed it), and only for
  // an app session: `variant` lets the hook mark one the MCP server could not tell from the CLI.
  "session.setCwd": {
    params: z.object({ ...sid, cwd: AbsolutePath, variant: SessionVariant.optional() }),
    result: SessionResult,
  },
  "session.hostOf": {
    // The hook's own parent pid, for the daemon to walk upwards to the CLI process. It keeps the
    // process-table read out of the hook: the daemon is long-lived and can hold a warm query
    // helper, a hook cannot. `online` is false when no online session of `cli` exists, so the hook
    // can stop at once. `complete` is false when the daemon could not read the process table; the
    // hook then reads it itself. `launcherPaths` are the hook's own bin script paths, used to tell
    // node running Conveno from a CLI running node.
    params: z.object({
      cli: CliKind,
      ppid: z.number().int().positive(),
      launcherPaths: z.array(z.string().min(1).max(1024)).max(4).optional(),
    }),
    result: z.object({
      online: z.boolean(),
      complete: z.boolean(),
      hostPid: z.number().int().positive().optional(),
    }),
  },
  "turn.start": {
    params: z.object({
      ...sid,
      /**
       * The CLI says the person typed this prompt (Grok, whose wake turns fire no prompt hook). A
       * wake handed over long ago that never became a turn goes back to queued instead of being
       * counted as this turn's.
       */
      typed: z.boolean().optional(),
      /**
       * Conveno's own continuation of the turn that just ended (Antigravity's relay ask), not a
       * prompt of the person's: no person turn is noted.
       */
      continuation: z.boolean().optional(),
    }),
    result: SessionResult,
  },
  "turn.end": {
    params: z.object({
      ...sid,
      /** False: never continue now, only record that the turn ended (the session is idle). */
      allowContinue: z.boolean().default(true),
      /**
       * The person interrupted the turn (Codex's `Interrupt` hook). Never continues. The CLI keeps
       * what a wake handed it until the person continues, so those messages count as unread now.
       */
      interrupted: z.boolean().optional(),
      /**
       * The CLI is idle and no turn runs (Grok's idle notice): a wake handed over long ago that never
       * became a turn goes back to queued instead of being marked read.
       */
      idle: z.boolean().optional(),
      maxChars,
      /**
       * How the turn ended. Set only by the hook that reports the CLI's own end of turn. For a
       * helper, the daemon sends its starter a short "finished" note from `finalText` when the
       * helper goes idle. Other sessions: only recorded (spool dedupe). Without it the call only
       * records that the session is idle.
       */
      outcome: TurnOutcome.optional(),
      /** The agent's last message of the turn: its answer. */
      finalText: z.string().max(FINAL_TEXT_MAX_CHARS).optional(),
      /** The CLI's own id for the turn, so a turn reported twice is taken once. */
      nativeTurnId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
      /**
       * The name of the file the hook kept this turn end in (the turn spool): the daemon removes it
       * as it takes the end, so it is never replayed for a later turn.
       */
      spool: z
        .string()
        .regex(/^[0-9]{1,16}-[0-9a-f]{8}\.json$/, "invalid spool file name")
        .optional(),
    }),
    result: TurnDelivery,
  },
  "turn.wake": {
    params: z.object({
      ...sid,
      /** Chosen by the listener. The newest listener of a session wins; older ones are told to stop. */
      listenerId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "invalid listener id"),
      /**
       * The conversation this listener serves. When the session has moved to another one
       * (`session.bind`), the listener is superseded: it gets nothing and must stop.
       */
      nativeId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
      maxChars,
    }),
    result: TurnDelivery.extend({ superseded: z.boolean() }),
  },
  /**
   * A window hands the daemon what its own wake needs (Antigravity: the conversation, agy's
   * `agentapi` and the language server's address and CSRF token, from the agent's shell or from
   * agy's shared server; with no token the daemon uses the one `wake.token` gave for `hostPid`, and
   * with no address it reads the port of `hostPid` from agy's log). The daemon keeps it in
   * memory only, never logs or stores it, and runs the wake until the window's process `hostPid`
   * exits. A newer request for the same window replaces the older one (`already: true`).
   * `hosted: false`: this daemon has no wake host for `cli`, or no token for the window.
   */
  "wake.host": {
    params: z.object({
      cli: CliKind,
      nativeId: z.string().regex(/^[0-9a-fA-F-]{8,64}$/, "invalid conversation id"),
      exe: z.string().min(1).max(4096),
      env: z
        .record(z.string().regex(/^ANTIGRAVITY_[A-Z0-9_]{1,64}$/), z.string().max(8192))
        .refine((e) => Object.keys(e).length <= 32, "too many variables"),
      hostPid: z.number().int().positive().optional(),
    }),
    result: z.object({ hosted: z.boolean(), already: z.boolean().optional() }),
  },
  /**
   * The program that started a window hands over the token it gave the window's CLI
   * (`windowTokenEnv`), with the CLI's process id. Antigravity removes the variable from its own
   * environment, so its hooks never see it. The daemon keeps it in memory only, for `wake.host` of
   * that process, and drops it when this connection closes.
   */
  "wake.token": {
    params: z.object({
      hostPid: z.number().int().positive(),
      token: z.string().regex(/^[A-Za-z0-9._~+/=-]{16,256}$/, "invalid token"),
    }),
    result: z.object({ ok: z.literal(true) }),
  },
  "daemon.shutdown": { params: z.object({}), result: z.object({ ok: z.literal(true) }) },
  "session.list": { params: ListParams, result: z.object({ sessions: z.array(Session) }) },
  // A helper asks to run a tool call its policy denies. Waits until the person answers or
  // `timeoutMs` passes (`0`: no time limit, it waits for the person as long as the helper runs).
  // The person answers on Conveno's screen (or in the starter's question box); no session answers
  // for them.
  "permission.ask": {
    params: z.object({
      ...sid,
      title: z.string().max(500).optional(),
      kind: z.string().max(100).optional(),
      timeoutMs: z.number().int().min(0).max(1_800_000),
      /** What happens when nobody answers. Default deny. */
      unanswered: z.enum(["deny", "allow"]).optional(),
    }),
    result: z.object({
      answer: z.enum(["allow_once", "allow_always", "deny", "unanswered", "worker_offline"]),
    }),
  },
  "message.send": {
    params: SendParams,
    result: SendResult,
  },
  "message.inbox": {
    params: z.object({
      ...sid,
      unreadOnly: z.boolean().default(true),
      limit: z.number().int().min(1).max(INBOX_MAX_LIMIT).default(INBOX_DEFAULT_LIMIT),
    }),
    result: z.object({
      messages: z.array(Message),
      unreadCount: z.number().int().min(0),
    }),
  },
  "message.deliver": {
    params: z.object({
      ...sid,
      limit: z.number().int().min(1).max(INBOX_MAX_LIMIT).default(DELIVER_DEFAULT_LIMIT),
      maxChars,
    }),
    // Atomically returns not-yet-delivered messages (urgent first, then createdAt) and marks them delivered, not read.
    result: z.object({
      messages: z.array(Message),
      remaining: z.number().int().min(0),
    }),
  },
  // A waker could not put delivered messages in front of the agent (no turn started): they go back
  // to queued, and a session the wake made busy is idle again. Read or acked messages stay as they are.
  "message.requeue": {
    params: z.object({ ...sid, ids: z.array(MessageId).min(1).max(ACK_MAX_IDS) }),
    result: z.object({ requeued: z.number().int().min(0) }),
  },
  "message.ack": {
    params: z.object({ ...sid, ids: z.array(MessageId).min(1).max(ACK_MAX_IDS) }),
    result: z.object({ acked: z.number().int().min(0) }),
  },
  // The last messages between sessions, oldest first, for the app's activity list. Never system
  // messages or the owner's. `cli` connections only.
  "message.recent": {
    params: z.object({
      limit: z.number().int().min(1).max(INBOX_MAX_LIMIT).default(RECENT_DEFAULT_LIMIT),
    }),
    result: z.object({ messages: z.array(RecentMessage) }),
  },
  // The owner's voice, `cli` connections only (the conveno app and command).
  "owner.send": {
    // Sent as `you`: the recipient sees `fromName` "you" and gets it like a session's message.
    params: z.object({
      to: Recipient,
      text: TextBody.shape.text,
      replyTo: messageEnvelopeShape.replyTo,
      urgent: messageEnvelopeShape.urgent,
      wake,
    }),
    result: SendResult,
  },
  "spawn.request": {
    params: z.object({
      ...sid,
      cli: CliKind,
      prompt: z.string().min(1).max(65_536),
      cwd: z.string().min(1).optional(),
      /** Open a visible terminal window instead of a background session. */
      window: z.boolean().default(false),
      name: SessionNameInput.optional(),
    }),
    // The new session registers itself later; `sessionId` is present only once it has.
    result: z.object({
      requestId: z.string().min(1),
      sessionId: SessionId.optional(),
    }),
  },
  // Wake `sessionId` once, with a `session.done` notice, when `target` next finishes: its turn
  // ends with nothing more to do, or it goes offline. `done: true` when the target is not busy now:
  // nothing is watched and no notice comes. Asking again for the same target changes nothing.
  // Memory only.
  "session.notifyWhenDone": {
    params: z.object({ ...sid, target: Recipient }),
    result: z.object({
      target: z.object({ id: SessionId, name: SessionName }),
      done: z.boolean(),
    }),
  },
  // A background helper's host (`conveno acp-host`) tells the session that started the helper about
  // the helper itself: a model it could not set, tool calls that were not allowed, a prompt that
  // failed, a stop. The daemon posts it as its own notice (`helper.note`), not as a message from
  // the helper, so it never stands in for the helper's answer. `sent: false` when no session
  // started the helper.
  "session.note": {
    params: z.object({ ...sid, text: z.string().min(1).max(1_800) }),
    result: z.object({ sent: z.boolean() }),
  },
  // Stop a helper. An `mcp` connection gives its own `sessionId` and may stop only helpers it
  // started. A `cli` connection (the person) omits it and may stop any helper on this computer.
  // `adapter` connections are refused.
  "helper.stop": {
    params: z.object({
      sessionId: SessionId.optional(),
      /** The helper, by id or name. */
      target: z.union([SessionId, SessionName]),
    }),
    result: z.object({
      target: z.object({ id: SessionId, name: SessionName }),
      /** False when it was already stopped or offline: nothing was done. */
      stopped: z.boolean(),
    }),
  },
  // The whole last answer of a helper, for the dashboard (its "finished" note is cut). `cli`
  // connections only.
  "helper.lastAnswer": {
    params: z.object({ sessionId: SessionId }),
    result: z.object({
      answer: z
        .object({
          text: z.string().max(FINAL_TEXT_MAX_CHARS),
          outcome: TurnOutcome,
          at: IsoTimestamp,
        })
        .optional(),
    }),
  },
  "events.subscribe": {
    // Without `sessionId`, a `cli` connection gets every event: all sessions, and what is
    // addressed to the owner. Other connections must give their own `sessionId`.
    params: z.object({
      sessionId: SessionId.optional(),
      topics: z.array(EventName).min(1).optional(),
    }),
    result: z.object({ subscribed: z.array(EventName) }),
  },
  // needs.* and message.report / message.status: see needs-you.ts.
  ...needsIpcMethods,
  ...deliveryIpcMethods,
  // relay.status and devices.*: see relay-ipc.ts.
  ...relayIpcMethods,
} as const;

export type IpcMethodName = keyof typeof ipcMethods;
export const IPC_METHOD_NAMES = Object.keys(ipcMethods) as IpcMethodName[];

export type IpcParams<M extends IpcMethodName> = z.infer<(typeof ipcMethods)[M]["params"]>;
export type IpcResult<M extends IpcMethodName> = z.infer<(typeof ipcMethods)[M]["result"]>;

export type ParsedIpcRequest = {
  [M in IpcMethodName]: { id: RpcId; method: M; params: IpcParams<M> };
}[IpcMethodName];

export type ParseRequestResult =
  | { ok: true; request: ParsedIpcRequest }
  | { ok: false; id: RpcId | null; error: RpcErrorObject };

function isMethod(name: string): name is IpcMethodName {
  return Object.hasOwn(ipcMethods, name);
}

/**
 * Validate a decoded JSON value as a Conveno IPC request: JSON-RPC envelope first, then the
 * params schema for the named method. Never throws; failures carry a ready-to-send error object.
 */
export function parseIpcRequest(input: unknown): ParseRequestResult {
  const env = RpcRequestEnvelope.safeParse(input);
  if (!env.success) {
    const rawId = (input as { id?: unknown } | null)?.id;
    const id = RpcId.safeParse(rawId);
    return {
      ok: false,
      id: id.success ? id.data : null,
      error: {
        code: RpcErrorCode.InvalidRequest,
        message: "Invalid Request",
        data: env.error.issues,
      },
    };
  }
  const { id, method, params } = env.data;
  if (!isMethod(method)) {
    return {
      ok: false,
      id,
      error: { code: RpcErrorCode.MethodNotFound, message: `Method not found: ${method}` },
    };
  }
  const parsed = ipcMethods[method].params.safeParse(params ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      id,
      error: {
        code: RpcErrorCode.InvalidParams,
        message: "Invalid params",
        data: parsed.error.issues,
      },
    };
  }
  return { ok: true, request: { id, method, params: parsed.data } as ParsedIpcRequest };
}

/** Build the JSON-RPC error response for a failed `parseIpcRequest`. */
export function errorResponseFor(r: Extract<ParseRequestResult, { ok: false }>) {
  return makeError(r.id, r.error.code, r.error.message, r.error.data);
}
