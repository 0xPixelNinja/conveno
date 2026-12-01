import { z } from "zod";
import { MessageId, SessionId, TicketId } from "./ids.js";
import {
  AnswerContent,
  HandoffContent,
  Message,
  messageEnvelopeShape,
  QuestionContent,
  Recipient,
  SystemContent,
  TextBody,
  TextContent,
} from "./message.js";
import {
  CliKind,
  DeliveryTier,
  IsoTimestamp,
  OWNER_ALIAS,
  SessionName,
  SessionNameInput,
  SessionNamePattern,
  SessionStatus,
  Sha256Hex,
} from "./primitives.js";
import { relayIpcMethods } from "./relay-ipc.js";
import type { RpcErrorObject } from "./rpc.js";
import { makeError, RpcErrorCode, RpcId, RpcRequestEnvelope } from "./rpc.js";
import {
  AUTO_LIMIT_MAX,
  AutoPauseReason,
  HostPids,
  RepoInfo,
  Session,
  STATUS_TEXT_MAX,
} from "./session.js";
import { Ticket, TicketStatus } from "./ticket.js";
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
});
const HelloResult = z.object({
  protocolVersion: z.literal(PROTOCOL_VERSION),
  daemonVersion: z.string().min(1),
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

const RegisterParams = z.object({
  /** Requested name. If omitted the daemon assigns one such as `claude@repo-1`. */
  name: SessionNameInput.optional(),
  cli: CliKind,
  cliVersion: z.string().min(1).max(64).optional(),
  cwd: z.string().min(1),
  repo: RepoInfo.optional(),
  pid: z.number().int().positive().optional(),
  /** The CLI process hosting the session. See `Session.hostPid`. */
  hostPid: z.number().int().positive().optional(),
  /** The MCP server's raw ancestor chain, nearest first (1 to 8 pids). */
  hostPids: HostPids.optional(),
  /** Set by the daemon when it spawned this session itself. */
  spawnedBy: SessionId.optional(),
  /** The session's MCP server matched a spawn record: a worker, whoever asked for it. */
  spawned: z.boolean().default(false),
  /**
   * Start in auto mode. A session Conveno spawned (`spawned` or `spawnedBy`) starts in auto mode
   * anyway; `false` turns that off. Omitted: off, until the orchestrator sends the session work.
   */
  auto: z.boolean().optional(),
  /**
   * A `conveno acp-host` registers the session it drives over the Agent Client Protocol: the
   * session's delivery tier is `acp`, and its host prompts it with waiting messages (section 6.8).
   */
  acp: z.boolean().default(false),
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
  includeOffline: z.boolean().default(false),
});

export const FORGET_MAX_SELECTORS = 100;

const ForgetParams = z
  .object({
    /** Sessions to forget, by id. */
    ids: z.array(SessionId).min(1).max(FORGET_MAX_SELECTORS).optional(),
    /** Exact names or `*` globs. A name or id selector is joined with `ids` by OR. */
    names: z.array(SessionNamePattern).min(1).max(FORGET_MAX_SELECTORS).optional(),
    /** Only sessions last seen at least this long ago. With no `ids` or `names`, every offline session this old. */
    olderThanMs: z.number().int().min(0).optional(),
    /** Report what would be forgotten and change nothing. */
    dryRun: z.boolean().default(false),
  })
  .refine((p) => p.ids !== undefined || p.names !== undefined || p.olderThanMs !== undefined, {
    message: "provide ids, names and/or olderThanMs",
  });

const ForgottenSession = z.object({ id: SessionId, name: SessionName });

const SetAutoParams = z
  .object({
    /** The session to change, by id or name. */
    session: z.union([SessionId, SessionName]),
    /** Turn auto mode on or off. On also lifts a pause. */
    auto: z.boolean().optional(),
    /** Lift a pause: a fresh window, and the queued messages start a new chain. */
    resume: z.literal(true).optional(),
    /** This session's limit (automatic turns per window and per chain); `null`: the daemon's. */
    limit: z.number().int().min(1).max(AUTO_LIMIT_MAX).nullable().optional(),
    /**
     * The calling session, when a session (not the owner's `conveno` command) asks. Only the
     * orchestrator may ask, only to resume a paused session, and once per window per session.
     */
    sessionId: SessionId.optional(),
  })
  .refine((p) => p.auto !== undefined || p.resume !== undefined || p.limit !== undefined, {
    message: "provide auto, resume and/or limit",
  });

/* ---------- turns ---------- */

/** What a turn hook gets back: messages to continue with, if any, and the auto-mode state behind the answer. */
export const TurnDelivery = z.object({
  /** Messages to put in front of the agent now, marked delivered. Empty means: let the turn end. */
  messages: z.array(Message),
  /** Messages still queued after this answer. */
  remaining: z.number().int().min(0),
  auto: z.boolean(),
  /** True while auto mode is paused by its limit. */
  paused: z.boolean(),
  pausedBy: AutoPauseReason.optional(),
  /** The current orchestrator, so the framing can tell its tasks apart from other messages. */
  orchestrator: SessionId.nullable(),
});
export type TurnDelivery = z.infer<typeof TurnDelivery>;

/* ---------- messages ---------- */

const sendShape = {
  ...sid,
  to: messageEnvelopeShape.to,
  urgent: messageEnvelopeShape.urgent,
  replyTo: messageEnvelopeShape.replyTo,
};
const SendParams = z.discriminatedUnion("kind", [
  TextContent.extend(sendShape),
  HandoffContent.extend(sendShape),
  QuestionContent.extend(sendShape),
  AnswerContent.extend(sendShape),
  SystemContent.extend(sendShape),
]);

/** `deliveredTo.name` is `you` when the message went to the owner. */
const SendResult = z.object({
  message: Message,
  delivery: DeliveryTier,
  deliveredTo: z.object({ id: SessionId, name: z.union([SessionName, z.literal(OWNER_ALIAS)]) }),
});

export const INBOX_DEFAULT_LIMIT = 50;
export const INBOX_MAX_LIMIT = 200;
export const DELIVER_DEFAULT_LIMIT = 20;
export const ACK_MAX_IDS = 100;
export const TICKET_DEFAULT_LIMIT = 50;
export const TICKET_MAX_LIMIT = 200;

/* ---------- peek ---------- */

export const PEEK_MODES = ["recent", "full", "summary"] as const;
export const PeekMode = z.enum(PEEK_MODES);
export type PeekMode = z.infer<typeof PeekMode>;

export const Turn = z.object({
  role: z.enum(["user", "assistant", "tool", "system"]),
  text: z.string(),
  ts: IsoTimestamp.optional(),
});
export type Turn = z.infer<typeof Turn>;

export const PEEK_DEFAULT_TURNS = 10;
export const PEEK_MAX_TURNS = 50;
export const PEEK_DEFAULT_CHARS = 20_000;
export const PEEK_MIN_CHARS = 200;
export const PEEK_MAX_CHARS = 100_000;
export const CLI_SESSION_ID_MAX = 200;
export const TRANSCRIPT_PATH_MAX = 4096;

/** One entry of another session's transcript, redacted. `at` is when the CLI recorded it, if it does. */
export const PeekTurn = z.object({
  role: z.enum(["user", "assistant", "tool"]),
  text: z.string(),
  at: IsoTimestamp.optional(),
});
export type PeekTurn = z.infer<typeof PeekTurn>;

/** A session named by id or by name. */
const SessionRef = z.union([SessionId, SessionNameInput]);

/* ---------- spawn ---------- */

export const SPAWN_MODES = ["visible", "headless"] as const;
export const SpawnMode = z.enum(SPAWN_MODES);
export type SpawnMode = z.infer<typeof SpawnMode>;

/* ---------- events ---------- */

export const EVENT_NAMES = [
  "message.received",
  "ticket.created",
  "ticket.answered",
  "session.updated",
  "orchestrator.changed",
] as const;
export const EventName = z.enum(EVENT_NAMES);
export type EventName = z.infer<typeof EventName>;

/** Method name used for every daemon-to-client event notification. */
export const EVENT_NOTIFICATION_METHOD = "event";

export const EventPayload = z.discriminatedUnion("event", [
  z.object({ event: z.literal("message.received"), data: z.object({ message: Message }) }),
  z.object({ event: z.literal("ticket.created"), data: z.object({ ticket: Ticket }) }),
  z.object({ event: z.literal("ticket.answered"), data: z.object({ ticket: Ticket }) }),
  z.object({
    event: z.literal("session.updated"),
    data: z.object({
      session: Session,
      change: z.enum(["registered", "updated", "unregistered", "offline"]),
    }),
  }),
  z.object({
    event: z.literal("orchestrator.changed"),
    data: z.object({ orchestrator: SessionId.nullable(), previous: SessionId.nullable() }),
  }),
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

/* ---------- method table ---------- */

export const ipcMethods = {
  hello: { params: HelloParams, result: HelloResult },
  auth: { params: AuthParams, result: z.object({ ok: z.literal(true) }) },
  "session.register": { params: RegisterParams, result: SessionResult },
  "session.heartbeat": {
    params: z.object(sid),
    result: z.object({ lastSeenAt: IsoTimestamp }),
  },
  "session.unregister": { params: z.object(sid), result: z.object({ ok: z.literal(true) }) },
  "session.rename": {
    params: z.object({ ...sid, name: SessionNameInput }),
    result: SessionResult,
  },
  "session.setStatus": { params: SetStatusParams, result: SessionResult },
  "session.byHost": {
    // The hook's own host pid. Matches by equality with an online session's `hostPid`; none or
    // several give null. With `cwd` the sessions that share the pid are narrowed to those whose
    // `cwd` is the same folder (OpenCode 2.x runs every folder in one server process).
    params: z.object({ pid: z.number().int().positive(), cwd: z.string().min(1).optional() }),
    result: z.object({ session: Session.nullable() }),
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
  "session.forget": {
    params: ForgetParams,
    // `forgotten` lists what was removed (or, with `dryRun`, what would be). Online sessions that
    // matched an `ids` or `names` selector are never removed and come back in `skippedOnline`.
    result: z.object({
      forgotten: z.array(ForgottenSession),
      skippedOnline: z.array(ForgottenSession),
    }),
  },
  "session.setAuto": { params: SetAutoParams, result: SessionResult },
  "turn.start": { params: z.object(sid), result: SessionResult },
  "turn.end": {
    params: z.object({
      ...sid,
      /** False: never continue now, only record that the turn ended (the session is idle). */
      allowContinue: z.boolean().default(true),
    }),
    result: TurnDelivery,
  },
  "turn.wake": {
    params: z.object({
      ...sid,
      /** Chosen by the listener. The newest listener of a session wins; older ones are told to stop. */
      listenerId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "invalid listener id"),
    }),
    result: TurnDelivery.extend({ superseded: z.boolean() }),
  },
  "session.setCliInfo": {
    // A hook reports the CLI's own session id and transcript file. The session is found like
    // `session.byHost`: by the hook's host pid. No unique match changes nothing.
    params: z
      .object({
        pid: z.number().int().positive(),
        cliSessionId: z.string().min(1).max(CLI_SESSION_ID_MAX).optional(),
        transcriptPath: z.string().min(1).max(TRANSCRIPT_PATH_MAX).optional(),
      })
      .refine((p) => p.cliSessionId !== undefined || p.transcriptPath !== undefined, {
        message: "provide cliSessionId and/or transcriptPath",
      }),
    result: z.object({ updated: z.boolean() }),
  },
  "session.setPeekable": {
    // The owner's switch (`conveno peek on|off`). Without `session` it applies to every session on this device.
    params: z.object({ session: SessionRef.optional(), peekable: z.boolean() }),
    result: z.object({
      sessions: z.array(z.object({ id: SessionId, name: SessionName, peekable: z.boolean() })),
    }),
  },
  "session.peek": {
    params: z.object({
      /** The asking session. Only the `conveno` command (a `cli` client) may leave it out: a person is asking. */
      sessionId: SessionId.optional(),
      /** The session to read, by id or name. */
      target: SessionRef,
      lastTurns: z.number().int().min(1).max(PEEK_MAX_TURNS).default(PEEK_DEFAULT_TURNS),
      /** Cap on the total characters of text returned; the oldest turns are dropped first. */
      maxChars: z
        .number()
        .int()
        .min(PEEK_MIN_CHARS)
        .max(PEEK_MAX_CHARS)
        .default(PEEK_DEFAULT_CHARS),
    }),
    result: z.object({
      session: z.object({ id: SessionId, name: SessionName, cli: CliKind }),
      turns: z.array(PeekTurn),
      /** True when earlier turns exist than the ones returned, or text was clipped. */
      truncated: z.boolean(),
      /** Always true on the wire: redaction is mandatory and not configurable per request. */
      redacted: z.literal(true),
      /** How many secrets were replaced. */
      redactions: z.number().int().min(0),
    }),
  },
  "daemon.shutdown": { params: z.object({}), result: z.object({ ok: z.literal(true) }) },
  "session.list": { params: ListParams, result: z.object({ sessions: z.array(Session) }) },
  "orchestrator.claim": {
    params: z.object(sid),
    result: z.object({ orchestrator: SessionId, previous: SessionId.nullable() }),
  },
  // The owner clears the lead: no session holds the role afterwards.
  "orchestrator.clear": {
    params: z.object({}),
    result: z.object({ previous: SessionId.nullable() }),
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
    }),
    // Atomically returns not-yet-delivered messages (urgent first, then createdAt) and marks them delivered, not read.
    result: z.object({ messages: z.array(Message), remaining: z.number().int().min(0) }),
  },
  "message.ack": {
    params: z.object({ ...sid, ids: z.array(MessageId).min(1).max(ACK_MAX_IDS) }),
    result: z.object({ acked: z.number().int().min(0) }),
  },
  // The owner's own mailbox and voice. `cli` connections only (the conveno app and command).
  "owner.inbox": {
    // Messages sent to `you`, oldest first. Unlike `message.inbox`, all of them by default.
    params: z.object({
      unreadOnly: z.boolean().default(false),
      limit: z.number().int().min(1).max(INBOX_MAX_LIMIT).default(INBOX_DEFAULT_LIMIT),
    }),
    result: z.object({ messages: z.array(Message), unreadCount: z.number().int().min(0) }),
  },
  "owner.ack": {
    params: z.object({ ids: z.array(MessageId).min(1).max(ACK_MAX_IDS) }),
    result: z.object({ acked: z.number().int().min(0) }),
  },
  "owner.send": {
    // Sent as `you`: the recipient sees `fromName` "you" and gets it like a session's message.
    params: z.object({
      to: Recipient,
      text: TextBody.shape.text,
      replyTo: messageEnvelopeShape.replyTo,
      urgent: messageEnvelopeShape.urgent,
    }),
    result: SendResult,
  },
  "message.history": {
    // Every message a session sent or received (including to and from `you`), oldest first.
    // `cli` connections only. `before` is a message id: only older messages are returned.
    params: z.object({
      session: SessionId,
      limit: z.number().int().min(1).max(INBOX_MAX_LIMIT).default(INBOX_DEFAULT_LIMIT),
      before: MessageId.optional(),
    }),
    // `more`: there are older messages than the ones returned.
    result: z.object({ messages: z.array(Message), more: z.boolean() }),
  },
  "ticket.create": {
    params: z.object({
      ...sid,
      question: z.string().min(1).max(8_000),
      options: z.array(z.string().min(1).max(500)).min(1).max(20).optional(),
      /** Who should answer: a session name or id, `orchestrator` (the default), or `you` (the person at the computer). */
      to: Recipient.optional(),
    }),
    result: z.object({ ticket: Ticket }),
  },
  "ticket.answer": {
    params: z.object({
      /** The answering session. Absent: the person at the terminal, over a `cli` connection. */
      sessionId: SessionId.optional(),
      ticketId: TicketId,
      response: z.string().min(1).max(65_536),
    }),
    result: z.object({ ticket: Ticket }),
  },
  "ticket.list": {
    params: z.object({
      /** Tickets addressed to this session or asked by it. Absent: every ticket, `cli` connections only. */
      sessionId: SessionId.optional(),
      status: TicketStatus.optional(),
      ticketId: TicketId.optional(),
      limit: z.number().int().min(1).max(TICKET_MAX_LIMIT).default(TICKET_DEFAULT_LIMIT),
    }),
    // `openCount` counts every open ticket in the same scope, whatever `status` and `limit` say.
    result: z.object({ tickets: z.array(Ticket), openCount: z.number().int().min(0) }),
  },
  "ticket.cancel": {
    params: z.object({ sessionId: SessionId.optional(), ticketId: TicketId }),
    result: z.object({ ticket: Ticket }),
  },
  "permission.relay": {
    // `cli` connections only. With `enabled` the relay of `target` is switched; without it the
    // call only lists. Turning it on binds the relay to the session that holds the orchestrator
    // role at that moment (`approver`): only that session can answer the worker's permission
    // tickets, even if the role moves later. `relays` is every session with the relay on.
    params: z.object({ target: SessionId.optional(), enabled: z.boolean().optional() }),
    result: z.object({
      relays: z.array(z.object({ session: SessionId, approver: SessionId })),
    }),
  },
  "permission.request": {
    params: z.object({
      ...sid,
      /** The tool the CLI wants to run, as the CLI names it (`Bash`, `apply_patch`, `Edit`). */
      tool: z.string().min(1).max(200),
      /** The shell command, for shell tools. */
      command: z.string().max(8_000).optional(),
      /** Files the call touches, when the CLI says which. */
      paths: z.array(z.string().min(1).max(1_024)).max(50).optional(),
      /** The CLI's own reason for asking. Shown as plain text. */
      description: z.string().max(1_000).optional(),
      /** Working folder of the call. */
      cwd: z.string().min(1).max(1_024).optional(),
    }),
    // `relay: false` says why the request stays with the CLI's own prompt. With `relay: true` the
    // ticket is open and the hook polls `ticket.list` for it.
    result: z.object({
      relay: z.boolean(),
      reason: z.string().optional(),
      ticket: Ticket.optional(),
    }),
  },
  "spawn.request": {
    params: z.object({
      ...sid,
      cli: CliKind,
      prompt: z.string().min(1).max(65_536),
      cwd: z.string().min(1).optional(),
      mode: SpawnMode.default("visible"),
      name: SessionNameInput.optional(),
    }),
    // The new session registers itself later; `sessionId` is present only once it has.
    result: z.object({
      requestId: z.string().min(1),
      mode: SpawnMode,
      sessionId: SessionId.optional(),
    }),
  },
  "peek.request": {
    params: z.object({
      ...sid,
      session: z.union([SessionId, SessionName]),
      mode: PeekMode,
      n: z.number().int().min(1).max(500).optional(),
    }),
    result: z.object({
      session: SessionId,
      mode: PeekMode,
      turns: z.array(Turn),
      /** Present for `summary` mode when the target produced one. */
      summary: z.string().optional(),
      truncated: z.boolean(),
      /** Always true on the wire: redaction is mandatory and not configurable per request. */
      redacted: z.literal(true),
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
