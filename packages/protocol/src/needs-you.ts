import { z } from "zod";
import { MessageId, SessionId } from "./ids.js";
import { CliKind, IsoTimestamp } from "./primitives.js";

/* ---------- "needs you": a session waiting on the person ---------- */

/** Most needs one session can have open at once. */
export const NEEDS_MAX_PER_SESSION = 8;
/** Longest question or request text, in characters. */
export const NEED_TEXT_MAX = 2_000;
/** Most answer options one need can offer. */
export const NEED_OPTIONS_MAX = 12;
/** Longest typed answer, in characters. */
export const NEED_ANSWER_MAX = 4_000;
/** Longest `needs.wait`. An adapter that waits longer asks again. */
export const NEED_WAIT_MAX_MS = 300_000;
/** Most helpers `needs.present` lists as asking in their own window. */
export const NEED_IN_WINDOW_MAX = 16;

export const NEED_KINDS = ["permission", "question"] as const;
/** `permission`: a tool call wants approval. `question`: the agent asked the person something. */
export const NeedKind = z.enum(NEED_KINDS);
export type NeedKind = z.infer<typeof NeedKind>;

/**
 * Where the person can answer. `here`: in Conveno's screen (the adapter waits for the answer with
 * `needs.wait`). `in-window`: only in the tool's own window; Conveno shows the need but cannot
 * answer it.
 */
export const NeedAnswerable = z.enum(["here", "in-window"]);
export type NeedAnswerable = z.infer<typeof NeedAnswerable>;

/**
 * What picking an option means, so a screen can label and colour it the same for every tool.
 * `other` for a question's options.
 */
export const NeedOptionEffect = z.enum(["allow_once", "allow_always", "deny", "other"]);
export type NeedOptionEffect = z.infer<typeof NeedOptionEffect>;

const NeedId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "invalid need id");

export const NeedOption = z.object({
  /** The adapter's own id for the option (an ACP `optionId`, a form value). Unique in the need. */
  id: z.string().min(1).max(128),
  label: z.string().min(1).max(200),
  effect: NeedOptionEffect.default("other"),
});
export type NeedOption = z.infer<typeof NeedOption>;

const needShape = {
  kind: NeedKind,
  /** The question, or what the tool call wants to do, as the person should read it. */
  text: z.string().min(1).max(NEED_TEXT_MAX),
  /** Choices. A permission SHOULD offer at least one allow and one deny option. */
  options: z.array(NeedOption).max(NEED_OPTIONS_MAX).optional(),
  /** The person may type an answer instead of (or besides) picking an option. */
  allowText: z.boolean().default(false),
  /** The tool or command a permission is for (`Bash`, `edit src/a.ts`), shown next to the text. */
  tool: z.string().min(1).max(200).optional(),
  answerable: NeedAnswerable,
  /** When the adapter gives up and falls back (its own timeout), if it has one. */
  expiresAt: IsoTimestamp.optional(),
};

/** One open need on a session, as `Session.needsYou` carries it. */
export const NeedsYou = z.object({
  id: NeedId,
  ...needShape,
  since: IsoTimestamp,
  /**
   * Set by the daemon: the session that started this helper, when its window can show a question
   * box. Absent: only Conveno's screen and the tool's own window.
   */
  askIn: SessionId.optional(),
});
export type NeedsYou = z.infer<typeof NeedsYou>;

/** The person's answer. At least one of `optionId` and `text`. */
export const NeedAnswer = z
  .object({
    optionId: z.string().min(1).max(128).optional(),
    text: z.string().min(1).max(NEED_ANSWER_MAX).optional(),
  })
  .refine((a) => a.optionId !== undefined || a.text !== undefined, {
    message: "provide optionId and/or text",
  });
export type NeedAnswer = z.infer<typeof NeedAnswer>;

/** One-time id of a need shown as a question box in the starter's window (`needs.present`). */
export const PresentationId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "invalid presentation id");
export type PresentationId = z.infer<typeof PresentationId>;

/** Where the person answered: Conveno's screen, or the question box in the starter's window. */
export const NeedAnsweredVia = z.enum(["tui", "box"]);
export type NeedAnsweredVia = z.infer<typeof NeedAnsweredVia>;

/** A helper that waits on the person, as the starter's question box names it. */
const NeedAsker = z.object({
  sessionId: SessionId,
  name: z.string().min(1).max(128),
  cli: CliKind,
});

/** Why a need was cleared without an answer from Conveno's screen. */
export const NeedClearReason = z.enum([
  /** The person answered in the tool's own window. */
  "answered_elsewhere",
  /** The adapter stopped waiting (timeout, turn cancelled) and used its fallback. */
  "expired",
  /** The tool no longer needs it (the call was cancelled, the turn ended). */
  "cancelled",
]);
export type NeedClearReason = z.infer<typeof NeedClearReason>;

export const needsIpcMethods = {
  // An adapter or hook says its session is waiting on the person. With `id` of a need already
  // open on the session, that need is replaced (its `since` is kept). Without `id` the daemon
  // picks one. The session shows it in `needsYou` until it is answered or cleared.
  "needs.set": {
    params: z.object({
      sessionId: SessionId,
      need: z.object({ id: NeedId.optional(), ...needShape }),
    }),
    result: z.object({ need: NeedsYou }),
  },
  // The adapter or hook says a need is over. Without `id`, every need of the session is cleared.
  // Clearing a need that is not open is not an error (`cleared: 0`).
  "needs.clear": {
    params: z.object({
      sessionId: SessionId,
      id: NeedId.optional(),
      reason: NeedClearReason.default("cancelled"),
    }),
    result: z.object({ cleared: z.number().int().min(0) }),
  },
  // The person answers. `via: "tui"`: from Conveno's screen, `cli` connections only; the conveno
  // command offers it only on its interactive screen. `via: "box"`: from a question box in the
  // starter's window, `mcp` connections only, with the `presentationId` this same connection got
  // from `needs.present` for this need, once. No MCP tool takes an answer as input. A need that is
  // `in-window` is refused with -32006.
  "needs.answer": {
    params: z.object({
      sessionId: SessionId,
      id: NeedId,
      answer: NeedAnswer,
      via: NeedAnsweredVia,
      presentationId: PresentationId.optional(),
    }),
    result: z.object({ ok: z.literal(true) }),
  },
  // The MCP server of `sessionId` (a helper's starter) asks for the next need to show the person as a question
  // box: the oldest open `here` need whose `askIn` is `sessionId` and that no box shows yet (or
  // need `id` of helper `from`). `mcp` connections only. The presentation belongs to this
  // connection and ends when the need is answered or cleared, with `needs.release`, or when the
  // connection closes. `inWindow`: helpers routed here that can only be answered in their own
  // window (no box is shown for those).
  "needs.present": {
    params: z.object({
      sessionId: SessionId,
      from: SessionId.optional(),
      id: NeedId.optional(),
    }),
    result: z.object({
      presentation: z.object({ id: PresentationId, from: NeedAsker, need: NeedsYou }).optional(),
      inWindow: z.array(NeedAsker).max(NEED_IN_WINDOW_MAX),
    }),
  },
  // The box closed without an answer (the person pressed Esc, the host declined, it timed out):
  // the need stays open everywhere else. Releasing a presentation that already ended is not an
  // error (`released: false`).
  "needs.release": {
    params: z.object({ sessionId: SessionId, presentationId: PresentationId }),
    result: z.object({ released: z.boolean() }),
  },
  // The adapter waits for the person's answer to one of its needs. Answers at once when the
  // answer is already in. `timeout`: nothing yet, ask again. `cleared`: the need was cleared or
  // the session went offline; stop waiting (`reason` says why when the adapter gave one). An answer
  // is handed over once, to the request it answered; it is never kept for a later, identical one.
  "needs.wait": {
    params: z.object({
      sessionId: SessionId,
      id: NeedId,
      timeoutMs: z.number().int().min(1).max(NEED_WAIT_MAX_MS),
      // Only watching (a question box in the starter's window): the answer is not handed over for
      // good, so it still reaches the adapter that is the request's own.
      peek: z.boolean().optional(),
      // The wait ends the need when this connection closes. For a hook process that can be killed
      // without a signal; long-lived adapters may reconnect and do not set it.
      endsWithConn: z.boolean().optional(),
    }),
    result: z.object({
      outcome: z.enum(["answered", "timeout", "cleared"]),
      answer: NeedAnswer.optional(),
      answeredAt: IsoTimestamp.optional(),
      reason: NeedClearReason.optional(),
    }),
  },
} as const;

/* ---------- delivery states ---------- */

/**
 * How far a message got, best known. `stored`: in the recipient's mailbox, not handed to the tool
 * yet. `delivered`: put in front of the agent. `held`: the tool took it but has not shown it yet
 * (a queued wake, a held channel message). `refused`: the tool said no; it is not shown. `unknown`:
 * handed over with no answer either way (a wake that timed out); it may or may not have landed.
 * `read`: the agent read it (`inbox`) or acked it.
 *
 * `held`, `refused` and `unknown` take the message out of the queue. A `refused` or `unknown`
 * message is never handed over again automatically, so it cannot arrive twice.
 */
export const DELIVERY_STATES = [
  "stored",
  "delivered",
  "held",
  "refused",
  "unknown",
  "read",
] as const;
export const DeliveryState = z.enum(DELIVERY_STATES);
export type DeliveryState = z.infer<typeof DeliveryState>;

/** What each delivery state means to a person, in plain words. */
export const DELIVERY_WORDS: Record<DeliveryState, string> = {
  stored: "Saved for its next turn",
  delivered: "Delivered",
  held: "Waiting until it's free",
  refused: "Couldn't deliver",
  unknown: "Not sure it arrived",
  read: "Read",
};

/**
 * The start of a refused message's detail when it was delivered and the turn it woke failed. It
 * stays "refused" so it is never handed over again, but "Couldn't deliver" would be wrong for it.
 */
export const TURN_FAILED = "its turn failed";

/**
 * The plain words for a state, with the adapter's short reason when it gave one. A held message
 * with a reason reads "On hold (reason)": the reason says what it waits for (a turn to end, or the
 * person). The reason's own end punctuation is dropped, since callers end the sentence.
 */
export function deliveryWords(state: DeliveryState, detail?: string): string {
  const d = detail?.trim().replace(/[.!?;:,\s]+$/, "");
  if (!d) return DELIVERY_WORDS[state];
  if (state === "refused" && d.startsWith(TURN_FAILED)) return `I${d.slice(1)}`;
  return `${state === "held" ? "On hold" : DELIVERY_WORDS[state]} (${d})`;
}

/** The states an adapter reports with `message.report`. */
export const ReportedDeliveryState = z.enum(["delivered", "held", "refused", "unknown"]);
export type ReportedDeliveryState = z.infer<typeof ReportedDeliveryState>;

export const MessageStatus = z.object({
  id: MessageId,
  /** The session the message went to. */
  to: SessionId,
  state: DeliveryState,
  /** When it reached this state. */
  at: IsoTimestamp,
  /** The adapter's short reason for `held`, `refused` or `unknown`. */
  detail: z.string().max(200).optional(),
});
export type MessageStatus = z.infer<typeof MessageStatus>;

export const deliveryIpcMethods = {
  // The recipient's adapter or hook says what happened to messages it was handed (or found
  // queued). `sessionId` is the recipient. A report never moves a message back: `read` stays
  // `read`, and a `delivered` report of a `refused` message is ignored. Unknown ids are skipped.
  "message.report": {
    params: z.object({
      sessionId: SessionId,
      ids: z.array(MessageId).min(1).max(100),
      state: ReportedDeliveryState,
      detail: z.string().max(200).optional(),
    }),
    result: z.object({ updated: z.number().int().min(0) }),
  },
  // A sender asks how far its messages got. Only messages `sessionId` sent are listed (a `cli`
  // connection may pass the owner's id). A message to another computer reads held until that computer answers.
  "message.status": {
    params: z.object({
      sessionId: SessionId,
      ids: z.array(MessageId).min(1).max(100),
    }),
    result: z.object({ statuses: z.array(MessageStatus) }),
  },
} as const;
