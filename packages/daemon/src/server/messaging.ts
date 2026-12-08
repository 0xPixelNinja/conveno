import {
  ackEntries,
  ConvenoError,
  formatHookContext,
  isOnline,
  type MailboxEntry,
  markDelivered,
  type NamedSession,
  pendingForInjection,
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
  RpcErrorCode,
  type SessionId,
  sanitizeLine,
} from "@conveno/protocol";
import { relayDownMessage, type Unreachable } from "../relay/hub-sessions.js";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { emitMessage } from "./events.js";
import { requireCli } from "./ipc.js";
import { sendToRemote } from "./relay.js";
import { namedOf, requireSession, touchHook } from "./sessions.js";
import { tierFor } from "./wake.js";

/** The online session that spawned `id`, if there is one. */
function spawnerOf(daemon: Daemon, rows: SessionRow[], id: SessionId): NamedSession | undefined {
  const spawnedBy = daemon.store.getSession(id)?.spawnedBy;
  const row = spawnedBy === undefined ? undefined : rows.find((r) => r.id === spawnedBy);
  const named = row === undefined ? undefined : namedOf([row])[0];
  return named && isOnline(named) ? named : undefined;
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
  const sender = requireSession(daemon, p.sessionId);
  if (sender.status === "offline") {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Session "${sender.name}" is offline. Register the session again before sending.`,
    );
  }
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
  // An ACP host reads this to tell whether its worker replied during a turn. Memory only.
  daemon.lastSent.set(sender.id, daemon.iso());
  return sent;
}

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
  try {
    target = resolveRecipient(p.to, namedOf(rows), daemon.store.holder());
  } catch (e) {
    // A helper writing to `lead` while nobody holds the role reaches the session that spawned it.
    const spawner = isLeadAlias(p.to) ? spawnerOf(daemon, rows, sender.id) : undefined;
    if (spawner) {
      target = spawner;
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
      tooManyUnreadMessage(targetRow.name, MAX_UNREAD_PER_SESSION),
    );
  }
  const message = make(p.to);
  daemon.store.insertMessage(message, targetRow.id, at, sender.hops);
  emitMessage(daemon, message, targetRow.id);
  return {
    message,
    delivery: tierFor(daemon, targetRow),
    deliveredTo: { id: targetRow.id, name: targetRow.name },
  };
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

/** A mailbox's messages, oldest first, marked read. */
export function readInboxOf(daemon: Daemon, id: SessionId, unreadOnly: boolean, limit: number) {
  const at = daemon.iso();
  return daemon.store.tx(() => {
    const entries = daemon.store.entries(id, unreadOnly ? { states: ["queued"] } : {});
    const res = readInbox(entries, { unreadOnly, limit, maxBytes: RESPONSE_BUDGET_BYTES }, at);
    const changed = new Set(res.returned.map((e) => e.message.id));
    for (const e of res.entries) if (changed.has(e.message.id)) daemon.store.saveEntry(id, e);
    // With unreadOnly only unread entries were loaded, so unreadCount is complete either way.
    return { messages: res.returned.map((e) => e.message), unreadCount: res.unreadCount };
  });
}

export function deliver(daemon: Daemon, p: IpcParams<"message.deliver">) {
  requireSession(daemon, p.sessionId);
  touchHook(daemon, p.sessionId);
  const at = daemon.iso();
  return daemon.store.tx(() => {
    const pending = pendingForInjection(daemon.store.entries(p.sessionId, { states: ["queued"] }));
    const fit = takeWithinBytes(pending.slice(0, p.limit), RESPONSE_BUDGET_BYTES);
    const { taken, preview } =
      p.maxChars === undefined
        ? { taken: fit }
        : takeWithinChars(fit, p.maxChars, (ms) => formatHookContext(ms));
    const updated = markDelivered(
      taken,
      taken.map((e) => e.message.id),
      at,
    );
    for (const e of updated) daemon.store.saveEntry(p.sessionId, e);
    // A preview's message stays queued, so the inbox tool still shows it in full.
    if (preview) return { messages: [preview], remaining: pending.length };
    return { messages: updated.map((e) => e.message), remaining: pending.length - taken.length };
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
