import type { DeliveryState, Message, MessageId, ReportedDeliveryState } from "@conveno/protocol";
import { renderBody } from "./message-format.js";

export const MAILBOX_STATES = ["queued", "delivered", "read", "acked"] as const;
export type MailboxState = (typeof MAILBOX_STATES)[number];

export interface MailboxEntry {
  message: Message;
  state: MailboxState;
  /** ISO timestamps of each transition reached. */
  queuedAt: string;
  deliveredAt?: string;
  readAt?: string;
  ackedAt?: string;
  /**
   * Automatic turns behind this message with no person in between, counted by the auto-mode
   * limit. 0 or absent for a message sent in a turn a person started.
   */
  hops?: number;
  /**
   * What the recipient's tool said after it was handed the message: it holds it, refused it,
   * nobody knows, or it confirmed the agent got it. Takes the message out of the queue. Absent:
   * nothing reported.
   */
  outcome?: DeliveryOutcome;
  outcomeAt?: string;
  outcomeDetail?: string;
}

/** The reported states kept next to the mailbox state. */
export type DeliveryOutcome = "delivered" | "held" | "refused" | "unknown";

const rank = (s: MailboxState): number => MAILBOX_STATES.indexOf(s);
const STAMP = {
  queued: "queuedAt",
  delivered: "deliveredAt",
  read: "readAt",
  acked: "ackedAt",
} as const;

export function createEntry(message: Message, at: string): MailboxEntry {
  return { message, state: "queued", queuedAt: at };
}

/**
 * Move an entry forward: queued, delivered, read, acked. Skipping ahead is allowed (an ack of a
 * queued message is valid) and the skipped timestamps are filled with `at`. Never moves
 * backwards: a request for an earlier or equal state returns the entry unchanged.
 */
export function advanceEntry(entry: MailboxEntry, to: MailboxState, at: string): MailboxEntry {
  if (rank(to) <= rank(entry.state)) return entry;
  const next: MailboxEntry = { ...entry, state: to };
  for (const s of MAILBOX_STATES) {
    if (rank(s) > rank(entry.state) && rank(s) <= rank(to)) next[STAMP[s]] = at;
  }
  return next;
}

/**
 * Unread means the agent has never been shown the message: still queued. A message a hook
 * injected (delivered) was already shown, so it is not unread. `inbox` with `unreadOnly = false`
 * still lists it.
 */
export const isUnread = (e: MailboxEntry): boolean => e.state === "queued";

/** Urgent first, then oldest first. Message ids are monotonic ULIDs, so id order is send order. */
export function compareEntries(a: MailboxEntry, b: MailboxEntry): number {
  if (a.message.urgent !== b.message.urgent) return a.message.urgent ? -1 : 1;
  return a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0;
}

export const orderEntries = (entries: readonly MailboxEntry[]): MailboxEntry[] =>
  [...entries].sort(compareEntries);

/**
 * Largest encoded size of the messages in one response. The frame limit is 1 MiB; this leaves
 * room for the JSON-RPC envelope and escaping.
 */
export const RESPONSE_BUDGET_BYTES = 900_000;

/**
 * The longest prefix of `entries` whose messages fit in `maxBytes` of JSON. Always keeps the
 * first entry, so one big message cannot block the queue forever.
 */
export function takeWithinBytes(
  entries: readonly MailboxEntry[],
  maxBytes: number,
): MailboxEntry[] {
  const out: MailboxEntry[] = [];
  let used = 2;
  for (const e of entries) {
    used += Buffer.byteLength(JSON.stringify(e.message)) + 1;
    if (out.length > 0 && used > maxBytes) break;
    out.push(e);
  }
  return out;
}

/** The note a cut preview ends with. */
export const previewNote = (chars: number): string =>
  `\n\n[conveno] Cut: this message has ${chars} characters, too many to show here. It stays unread: read it in full with the inbox tool.`;

/**
 * A copy of `message` for display only, as text whose body is cut so that `render([copy])` fits in
 * `maxChars`, ending with `previewNote`. Same id, sender and time as the message.
 */
export function previewOf(
  message: Message,
  maxChars: number,
  render: (messages: Message[]) => string,
): Message {
  const full = renderBody(message);
  const note = previewNote(full.length);
  const { body: _b, kind: _k, ...envelope } = message;
  const withText = (text: string): Message => ({ ...envelope, kind: "text", body: { text } });
  let cut = full.slice(0, Math.max(0, maxChars - render([withText(note)]).length));
  for (;;) {
    const copy = withText(cut + note);
    const over = render([copy]).length - maxChars;
    if (over <= 0 || cut.length === 0) return copy;
    cut = cut.slice(0, Math.max(0, cut.length - over));
  }
}

/**
 * The longest prefix of `entries` whose framed text (`render(messages, false)`) fits in
 * `maxChars`. When even the
 * first entry alone does not fit, nothing is taken and `preview` is a cut copy of its message
 * (`previewOf`, measured with `render(messages, true)`): the entry stays queued, so the inbox tool still shows it in full, and the queue
 * moves on once it is read.
 */
export function takeWithinChars(
  entries: readonly MailboxEntry[],
  maxChars: number,
  render: (messages: Message[], preview: boolean) => string,
): { taken: MailboxEntry[]; preview?: Message } {
  const taken: MailboxEntry[] = [];
  for (const e of entries) {
    if (
      render(
        [...taken, e].map((t) => t.message),
        false,
      ).length > maxChars
    )
      break;
    taken.push(e);
  }
  const first = entries[0];
  if (taken.length > 0 || first === undefined) return { taken };
  return { taken, preview: previewOf(first.message, maxChars, (ms) => render(ms, true)) };
}

export interface InboxQuery {
  unreadOnly: boolean;
  limit: number;
  /** Stop adding messages once their JSON would pass this many bytes. */
  maxBytes?: number;
  /**
   * Return the newest messages instead of urgent-first, oldest-first. The page is still ordered
   * oldest first. For a mailbox a person reads as a feed, which never stops growing.
   */
  newest?: boolean;
}

const byIdAsc = (a: MailboxEntry, b: MailboxEntry): number =>
  a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0;

/**
 * What `inbox` returns: filtered, ordered, limited, with the returned entries moved to `read`.
 * `unreadCount` is the number of unread entries remaining afterwards.
 */
export function readInbox(
  entries: readonly MailboxEntry[],
  query: InboxQuery,
  at: string,
): { returned: MailboxEntry[]; entries: MailboxEntry[]; unreadCount: number } {
  const wanted = entries.filter((e) => !query.unreadOnly || isUnread(e));
  const ordered = query.newest ? wanted.sort((a, b) => byIdAsc(b, a)) : orderEntries(wanted);
  const limited = ordered.slice(0, Math.max(0, query.limit));
  const picked = query.maxBytes === undefined ? limited : takeWithinBytes(limited, query.maxBytes);
  const ids = new Set(picked.map((e) => e.message.id));
  const updated = entries.map((e) => (ids.has(e.message.id) ? advanceEntry(e, "read", at) : e));
  const back = updated.filter((e) => ids.has(e.message.id));
  const returned = query.newest ? back.sort(byIdAsc) : orderEntries(back);
  return { returned, entries: updated, unreadCount: updated.filter(isUnread).length };
}

/** Entries to inject into the agent's next turn: still queued, in delivery order. */
export const pendingForInjection = (entries: readonly MailboxEntry[]): MailboxEntry[] =>
  orderEntries(entries.filter((e) => e.state === "queued"));

/** Mark the given entries delivered (hook injection). */
export function markDelivered(
  entries: readonly MailboxEntry[],
  ids: readonly MessageId[],
  at: string,
): MailboxEntry[] {
  const set = new Set<string>(ids);
  return entries.map((e) => (set.has(e.message.id) ? advanceEntry(e, "delivered", at) : e));
}

/**
 * Move delivered entries to read: the turn that carried them started or ended, so the agent was
 * shown them. Queued entries were never handed over, and held, refused and unknown ones may not
 * have landed: all stay as they are. With no `ids`, every entry qualifies. Returns the changed ones.
 */
export function readDelivered(
  entries: readonly MailboxEntry[],
  at: string,
  ids?: readonly MessageId[],
): MailboxEntry[] {
  const set = ids ? new Set<string>(ids) : undefined;
  const changed: MailboxEntry[] = [];
  for (const e of entries) {
    if (set && !set.has(e.message.id)) continue;
    if (e.state !== "delivered") continue;
    if (e.outcome !== undefined && e.outcome !== "delivered") continue;
    changed.push(advanceEntry(e, "read", at));
  }
  return changed;
}

/** Ack by id. Unknown ids are ignored; already-acked ids are not counted again. */
export function ackEntries(
  entries: readonly MailboxEntry[],
  ids: readonly MessageId[],
  at: string,
): { entries: MailboxEntry[]; acked: number } {
  const set = new Set<string>(ids);
  let acked = 0;
  const out = entries.map((e) => {
    if (!set.has(e.message.id) || e.state === "acked") return e;
    acked++;
    return advanceEntry(e, "acked", at);
  });
  return { entries: out, acked };
}

/**
 * Put delivered entries back to queued: a wake handed them over, but no turn showed them. Only
 * `delivered` moves back; read and acked entries were seen and stay. Unknown ids are ignored.
 */
export function requeueEntries(
  entries: readonly MailboxEntry[],
  ids: readonly MessageId[],
): { entries: MailboxEntry[]; changed: MailboxEntry[] } {
  const set = new Set<string>(ids);
  const changed: MailboxEntry[] = [];
  const out = entries.map((e) => {
    if (!set.has(e.message.id) || e.state !== "delivered") return e;
    // Never hand a message over again when it may already have landed, did land, or the tool
    // said no.
    if (e.outcome !== undefined && e.outcome !== "held") return e;
    const { deliveredAt: _d, outcome: _o, outcomeAt: _oa, outcomeDetail: _od, ...rest } = e;
    const back: MailboxEntry = { ...rest, state: "queued" };
    changed.push(back);
    return back;
  });
  return { entries: out, changed };
}

/** The delivery state of an entry, as `message.status` reports it, with when it got there. */
export function deliveryStateOf(e: MailboxEntry): {
  state: DeliveryState;
  at: string;
  detail?: string;
} {
  if (e.state === "read" || e.state === "acked") {
    return { state: "read", at: e.readAt ?? e.ackedAt ?? e.queuedAt };
  }
  if (e.outcome !== undefined) {
    return {
      state: e.outcome,
      at: e.outcomeAt ?? e.deliveredAt ?? e.queuedAt,
      ...(e.outcomeDetail !== undefined ? { detail: e.outcomeDetail } : {}),
    };
  }
  if (e.state === "delivered") return { state: "delivered", at: e.deliveredAt ?? e.queuedAt };
  return { state: "stored", at: e.queuedAt };
}

/**
 * Apply an adapter's report to the entries named by `ids`. A read message stays read, a refused
 * one stays refused, and a confirmed delivered one stays delivered (reports of one hand-over can
 * arrive out of order). `delivered` replaces `held` and `unknown`. `held`,
 * `refused` and `unknown` take a queued message out of the queue. Returns the entries that changed.
 */
export function reportEntries(
  entries: readonly MailboxEntry[],
  ids: readonly MessageId[],
  state: ReportedDeliveryState,
  at: string,
  detail?: string,
): MailboxEntry[] {
  const set = new Set<string>(ids);
  const changed: MailboxEntry[] = [];
  for (const e of entries) {
    if (!set.has(e.message.id)) continue;
    if (e.state === "read" || e.state === "acked" || e.outcome === "refused") continue;
    if (e.outcome === "delivered") continue;
    const base = advanceEntry(e, "delivered", at);
    let next: MailboxEntry;
    if (state === "delivered") {
      const { outcomeDetail: _d, ...rest } = base;
      next = { ...rest, outcome: "delivered", outcomeAt: at };
    } else {
      if (e.outcome === state && e.outcomeDetail === detail) continue;
      const { outcomeDetail: _d, ...rest } = base;
      next = {
        ...rest,
        outcome: state,
        outcomeAt: at,
        ...(detail ? { outcomeDetail: detail } : {}),
      };
    }
    changed.push(next);
  }
  return changed;
}
