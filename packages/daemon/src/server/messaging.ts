import {
  ackEntries,
  ConvenoError,
  cliDescriptor,
  formatHookContext,
  type MailboxEntry,
  markDelivered,
  type NamedSession,
  pendingForInjection,
  presenceOf,
  RESPONSE_BUDGET_BYTES,
  readInbox,
  resolveRecipient,
  takeWithinBytes,
  takeWithinChars,
  tooManyUnreadMessage,
} from "@conveno/core";
import {
  type CliKind,
  type IpcParams,
  isLeadAlias,
  type Message,
  newMessageId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  RECENT_TEXT_MAX,
  REPORTS_TO_ALIAS,
  RpcErrorCode,
  SessionId,
  sanitizeLine,
  toolNamedBy,
} from "@conveno/protocol";
import { relayDownMessage, type Unreachable } from "../relay/hub-sessions.js";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { emitMessage } from "./events.js";
import { requireCli } from "./ipc.js";
import { orchestratorNow } from "./lead.js";
import { pausedNow } from "./loop.js";
import { sendToRemote } from "./relay.js";
import { noteTask } from "./results.js";
import { namedOf, requireOnline, requireSession, resolveId, touchHook } from "./sessions.js";
import { awaitsFirstMessage, tierFor } from "./wake.js";

/**
 * The session `id` reports to (its spawner, or the lead it was handed to), present or not, following
 * aliases. Undefined when there is none or it ended.
 */
function reportsToOf(daemon: Daemon, id: SessionId): NamedSession | undefined {
  const me = daemon.store.getSession(id);
  const ref = me?.reportsTo ?? me?.spawnedBy;
  const row = ref === undefined ? undefined : resolveId(daemon, ref);
  return row && row.retiredAt === undefined ? namedOf([row])[0] : undefined;
}

/** Unread messages one session may hold. */
export const MAX_UNREAD_PER_SESSION = 1000;

/** The error for a message to a computer that cannot be reached, or undefined if it can. */
function unreachableError(u: Unreachable | undefined): ConvenoError | undefined {
  if (!u) return undefined;
  if (u.why === "unknown") {
    return new ConvenoError(
      RpcErrorCode.NotFound,
      `No linked computer is named "${u.prefix}". Run list_sessions to see who is available.`,
      "no_such_device",
    );
  }
  if (u.why === "relay_down") {
    return new ConvenoError(RpcErrorCode.NotFound, relayDownMessage(u.computer), "relay_offline");
  }
  return new ConvenoError(
    RpcErrorCode.NotFound,
    `${u.computer} is offline, so the message wasn't sent.`,
    "computer_offline",
  );
}

export function sendMessage(daemon: Daemon, p: IpcParams<"message.send">) {
  // Sending is proof of life: an away sender is back.
  const sender = requireOnline(daemon, p.sessionId);
  if (p.kind === "system") {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      'Messages of kind "system" are made by the Conveno daemon only. Send kind "text" instead.',
    );
  }
  const sent = deliverFrom(
    daemon,
    {
      id: sender.id,
      name: sender.name,
      cli: sender.cli,
      hops: sender.status === "busy" ? sender.turnHops : 0,
    },
    p,
  );
  // An ACP host reads this to tell whether its helper replied during a turn. Memory only.
  daemon.lastSent.set(sender.id, daemon.iso());
  return sent;
}

/** A result kept for the person (nobody led): the helper's own agent never sees it. */
export const isKeptResult = (e: MailboxEntry): boolean =>
  e.message.to === OWNER_ALIAS && e.message.result !== undefined;

/** The recipient names the owner: `you`, or the id of a message the owner sent. */
export function isOwnerRecipient(to: string): boolean {
  return to === OWNER_ALIAS || to === OWNER_SESSION_ID;
}

/**
 * Route one message from \`sender\` (a session, or the owner) to a session, or to a session on
 * another device. The owner is not a session and has no inbox: a session cannot message \`you\`.
 */
export function deliverFrom(
  daemon: Daemon,
  sender: { id: SessionId; name: string; cli?: CliKind; hops: number },
  p: {
    to: string;
    kind: Message["kind"];
    body: Message["body"];
    urgent: boolean;
    replyTo?: Message["id"];
    /** False: "record only", the message never wakes the recipient. Default true. */
    wake?: boolean;
  },
) {
  if (p.replyTo !== undefined && !daemon.store.hasMessage(p.replyTo)) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Message ${p.replyTo} does not exist, so it cannot be replied to. Check the message id.`,
    );
  }
  const at = daemon.iso();
  const rows = daemon.store.allSessions();
  // A message from the lead is stamped as such now, so it stays a task after a swap.
  const fromLead = sender.id === OWNER_SESSION_ID ? undefined : daemon.store.holder() === sender.id;
  const make = (to: string): Message =>
    ({
      id: newMessageId(),
      from: sender.id,
      to,
      kind: p.kind,
      body: p.body,
      urgent: p.urgent,
      createdAt: at,
      fromName: sender.name,
      ...(sender.cli !== undefined ? { fromCli: sender.cli } : {}),
      ...(p.replyTo !== undefined ? { replyTo: p.replyTo } : {}),
      ...(p.wake === false ? { quiet: true } : {}),
      ...(fromLead !== undefined ? { fromLead } : {}),
    }) as Message;
  if (isOwnerRecipient(p.to)) {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      sender.id === OWNER_SESSION_ID
        ? "You cannot send a message to yourself."
        : "The user reads your replies in this session. Answer there instead of sending a message.",
    );
  }
  let target: NamedSession;
  /** The closed window named in `to`, when the message went to the open one that took its place. */
  let insteadOf: string | undefined;
  try {
    if (p.to === REPORTS_TO_ALIAS) {
      const upstream = reportsToOf(daemon, sender.id);
      if (!upstream) {
        throw new ConvenoError(
          RpcErrorCode.NotFound,
          "This session reports to nobody. Send to a session by name, or to lead.",
        );
      }
      target = upstream;
    } else {
      // An id a merge or a replacement retired reaches the session it became.
      const to =
        SessionId.safeParse(p.to).success && !rows.some((r) => r.id === p.to)
          ? (resolveId(daemon, p.to)?.id ?? p.to)
          : p.to;
      target = resolveRecipient(to, namedOf(rows), daemon.store.holder(), sender.id);
      const open =
        sender.id === OWNER_SESSION_ID ? undefined : openInstead(rows, target, to, sender.id);
      if (open) {
        insteadOf = target.name;
        target = open;
      }
    }
  } catch (e) {
    // A helper writing to `lead` while nobody holds the role reaches the session it reports to.
    const upstream = isLeadAlias(p.to) ? reportsToOf(daemon, sender.id) : undefined;
    if (upstream) {
      target = upstream;
    } else {
      // No local session by that name or id: try the owner's other devices.
      const remote =
        e instanceof ConvenoError && e.code === RpcErrorCode.NotFound
          ? daemon.relay?.resolveRemote(p.to)
          : undefined;
      if (!remote) {
        if (e instanceof ConvenoError && e.code === RpcErrorCode.NotFound) {
          throw unreachableError(daemon.relay?.unreachable?.(p.to)) ?? e;
        }
        throw e;
      }
      return sendToRemote(daemon, make(p.to), remote, sender.hops);
    }
  }
  const targetRow = rows.find((r) => r.id === target.id) as SessionRow;
  if (daemon.store.unreadCount(targetRow.id) >= MAX_UNREAD_PER_SESSION) {
    throw new ConvenoError(
      RpcErrorCode.LimitExceeded,
      tooManyUnreadMessage(targetRow.name, MAX_UNREAD_PER_SESSION) +
        (presenceOf(target) === "here" ? "" : ` It is ${presenceOf(target)} right now.`),
    );
  }
  // A tool word ("Claude Code") is stored as the session it reached.
  const message = make(
    toolNamedBy(p.to) !== undefined && target.name !== p.to ? target.name : p.to,
  );
  daemon.store.insertMessage(message, targetRow.id, at, sender.hops);
  const isTask = noteTask(daemon, message, targetRow);
  emitMessage(daemon, message, targetRow.id);
  // A session that is not the lead gets no answer by itself: its message opens no task.
  const noAnswer = answerNote(daemon, sender.id, targetRow, message, isTask, fromLead);
  // A limit paused the recipient: the person's own messages still go through, others wait.
  const paused =
    sender.id === OWNER_SESSION_ID ? undefined : pausedNow(daemon, targetRow, sender.hops);
  return {
    message,
    delivery: tierFor(daemon, targetRow),
    ...(isTask ? { task: true as const } : {}),
    ...(noAnswer ? { noAnswer } : {}),
    deliveredTo: {
      id: targetRow.id,
      name: targetRow.name,
      presence: presenceOf(target),
      ...(targetRow.status === "busy" ? { busy: true as const } : {}),
      ...(paused !== undefined ? { paused } : {}),
      ...(insteadOf !== undefined ? { insteadOf } : {}),
      ...(awaitsFirstMessage(daemon, targetRow)
        ? { awaitsFirstMessage: true as const, cli: targetRow.cli }
        : {}),
    },
  };
}

/**
 * A message named a window that is closed, while the same tool has a window open in the same
 * folder: a lead that remembers the old window's name means the open one. One open window takes
 * it; several are an error that lists them, so the sender picks. Background helpers, ids and
 * tool words ("codex") are left alone: a tool word already means the open window.
 */
function openInstead(
  rows: readonly SessionRow[],
  target: NamedSession,
  to: string,
  from: SessionId,
): NamedSession | undefined {
  if (to !== target.name || presenceOf(target) !== "offline" || target.helper === true) {
    return undefined;
  }
  const closed = rows.find((r) => r.id === target.id);
  if (!closed?.cli) return undefined;
  const open = namedOf(
    rows.filter(
      (r) => r.id !== from && r.id !== closed.id && r.cli === closed.cli && r.cwd === closed.cwd,
    ),
  ).filter((s) => s.retired !== true && s.helper !== true && presenceOf(s) !== "offline");
  if (open.length === 1) return open[0];
  if (open.length > 1) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `${target.name} is closed. These ${cliDescriptor(closed.cli)?.name ?? closed.cli} windows are open in its folder: ${open.map((s) => s.name).join(", ")}. Pick one.`,
    );
  }
  return undefined;
}

/**
 * Why a message from a window to another session opens no task, when its sender may have meant
 * one: `no_lead` (nobody leads) or `other_lead` (another session leads). Nothing for the lead's
 * own messages, replies, record-only and system messages, and mail to the lead, to oneself or to
 * the session the sender reports to.
 */
function answerNote(
  daemon: Daemon,
  from: SessionId,
  to: SessionRow,
  message: Message,
  isTask: boolean,
  fromLead: boolean | undefined,
): "no_lead" | "other_lead" | undefined {
  if (isTask || from === OWNER_SESSION_ID || fromLead !== false) return undefined;
  if (message.kind === "system" || message.quiet === true || message.replyTo !== undefined) {
    return undefined;
  }
  const lead = orchestratorNow(daemon);
  const sender = daemon.store.getSession(from);
  if (to.id === lead || to.id === from) return undefined;
  if (sender && (sender.spawnedBy === to.id || sender.reportsTo === to.id)) return undefined;
  return lead === null ? "no_lead" : "other_lead";
}

/** The last messages between sessions, oldest first, for the app's activity list. */
export function recent(daemon: Daemon, conn: Conn, p: IpcParams<"message.recent">) {
  requireCli(conn, "list recent messages");
  const messages = daemon.store.recentMessages(p.limit).flatMap(({ message: m, recipient }) => {
    if (m.kind === "system") return [];
    const to = daemon.store.getSession(recipient);
    if (!to) return [];
    const said = sanitizeLine(m.kind === "text" ? firstLineOf(m.body.text) : m.body.goal);
    const chars = [...said];
    const text =
      chars.length > RECENT_TEXT_MAX ? `${chars.slice(0, RECENT_TEXT_MAX - 1).join("")}…` : said;
    return [
      {
        id: m.id,
        from: m.from,
        ...(m.fromName !== undefined ? { fromName: m.fromName } : {}),
        ...(m.fromCli !== undefined ? { fromCli: m.fromCli } : {}),
        to: to.id,
        toName: to.name,
        toCli: to.cli,
        text,
        createdAt: m.createdAt,
      },
    ];
  });
  return { messages: messages.reverse() };
}

export function ownerSend(daemon: Daemon, conn: Conn, p: IpcParams<"owner.send">) {
  requireCli(conn, "send as the owner");
  return deliverFrom(
    daemon,
    { id: OWNER_SESSION_ID, name: OWNER_ALIAS, hops: 0 },
    {
      to: p.to,
      kind: "text",
      body: { text: p.text },
      urgent: p.urgent,
      wake: p.wake,
      ...(p.replyTo !== undefined ? { replyTo: p.replyTo } : {}),
    },
  );
}

export function inbox(daemon: Daemon, p: IpcParams<"message.inbox">) {
  requireSession(daemon, p.sessionId);
  return readInboxOf(daemon, p.sessionId, p.unreadOnly, p.limit);
}

/**
 * A mailbox's messages, marked read. Unread ones come oldest first, in the order to act on them;
 * the whole mailbox comes newest first, so the latest (a result just posted) is never cut off.
 */
export function readInboxOf(daemon: Daemon, id: SessionId, unreadOnly: boolean, limit: number) {
  const at = daemon.iso();
  return daemon.store.tx(() => {
    const entries = daemon.store
      .entries(id, unreadOnly ? { states: ["queued"] } : {})
      .filter((e) => !isKeptResult(e));
    const res = readInbox(
      entries,
      { unreadOnly, limit, maxBytes: RESPONSE_BUDGET_BYTES, newest: !unreadOnly },
      at,
    );
    const changed = new Set(res.returned.map((e) => e.message.id));
    for (const e of res.entries) if (changed.has(e.message.id)) daemon.store.saveEntry(id, e);
    const messages = res.returned.map((e) => e.message);
    // With unreadOnly only unread entries were loaded, so unreadCount is complete either way.
    return { messages: unreadOnly ? messages : messages.reverse(), unreadCount: res.unreadCount };
  });
}

export function deliver(daemon: Daemon, p: IpcParams<"message.deliver">) {
  requireSession(daemon, p.sessionId);
  touchHook(daemon, p.sessionId);
  const at = daemon.iso();
  const orchestrator = orchestratorNow(daemon);
  return daemon.store.tx(() => {
    const pending = pendingForInjection(
      daemon.store.entries(p.sessionId, { states: ["queued"] }),
    ).filter((e) => !isKeptResult(e));
    const fit = takeWithinBytes(pending.slice(0, p.limit), RESPONSE_BUDGET_BYTES);
    const { taken, preview } =
      p.maxChars === undefined
        ? { taken: fit }
        : takeWithinChars(fit, p.maxChars, (ms) => formatHookContext(ms, orchestrator));
    const updated = markDelivered(
      taken,
      taken.map((e) => e.message.id),
      at,
    );
    for (const e of updated) daemon.store.saveEntry(p.sessionId, e);
    // A preview's message stays queued, so the inbox tool still shows it in full.
    if (preview) return { messages: [preview], remaining: pending.length, orchestrator };
    return {
      messages: updated.map((e) => e.message),
      remaining: pending.length - taken.length,
      orchestrator,
    };
  });
}

export function ack(daemon: Daemon, p: IpcParams<"message.ack">) {
  requireSession(daemon, p.sessionId);
  return ackFor(daemon, p.sessionId, p.ids);
}

export function ackFor(daemon: Daemon, id: SessionId, ids: Message["id"][]) {
  const at = daemon.iso();
  return daemon.store.tx(() => {
    const entries: MailboxEntry[] = daemon.store.entries(id, { ids });
    const res = ackEntries(entries, ids, at);
    for (const e of res.entries) daemon.store.saveEntry(id, e);
    return { acked: res.acked };
  });
}

/** The first line of a text that has something on it. */
export function firstLineOf(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
}
