import { z } from "zod";
import { MessageId, SessionId } from "./ids.js";
import {
  CliKind,
  IsoTimestamp,
  LEAD_ALIAS,
  ORCHESTRATOR_ALIAS,
  OWNER_ALIAS,
  REPORTS_TO_ALIAS,
  RemoteSessionName,
  SessionName,
  ToolWord,
} from "./primitives.js";
import { utf8ByteLength } from "./util.js";

export const TEXT_MAX_BYTES = 64 * 1024;

const boundedText = (maxBytes: number) =>
  z.string().refine((s) => utf8ByteLength(s) <= maxBytes, { message: `exceeds ${maxBytes} bytes` });

/** A message recipient: a session id, a session name, `lead` (or `orchestrator`), or `you` (the owner). */
export const Recipient = z.union([
  z.literal(ORCHESTRATOR_ALIAS),
  z.literal(LEAD_ALIAS),
  z.literal(OWNER_ALIAS),
  z.literal(REPORTS_TO_ALIAS),
  SessionId,
  SessionName,
  RemoteSessionName,
  ToolWord,
]);
export type Recipient = z.infer<typeof Recipient>;

export const TextBody = z.object({ text: boundedText(TEXT_MAX_BYTES) });
export const HandoffBody = z.object({
  goal: z.string().min(1).max(2_000),
  state: z.string().max(16_000),
  nextSteps: z.array(z.string().min(1).max(1_000)).max(50),
  filesTouched: z.array(z.string().min(1).max(1_024)).max(200),
});
export const SystemBody = z.object({
  event: z.string().min(1).max(64),
  detail: z.string().max(2_000).optional(),
});

/** `{kind, body}` pairs. Shared by the stored envelope and the `message.send` params. */
export const TextContent = z.object({ kind: z.literal("text"), body: TextBody });
export const HandoffContent = z.object({ kind: z.literal("handoff"), body: HandoffBody });
export const SystemContent = z.object({ kind: z.literal("system"), body: SystemBody });

export const MessageContent = z.discriminatedUnion("kind", [
  TextContent,
  HandoffContent,
  SystemContent,
]);
export type MessageContent = z.infer<typeof MessageContent>;

export const MESSAGE_KINDS = ["text", "handoff", "system"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** How a helper's turn ended, as its tool reported it. */
export const TURN_OUTCOMES = [
  "completed",
  "interrupted",
  "failed",
  "refused",
  "max_tokens",
] as const;
export const TurnOutcome = z.enum(TURN_OUTCOMES);
export type TurnOutcome = z.infer<typeof TurnOutcome>;

/** Most characters of a task's text a result names it by. */
export const TASK_TITLE_MAX = 80;

/**
 * On a message the daemon posts for a helper when a turn on a task the lead gave it ends: the
 * helper's final answer goes back to the lead without the helper sending it. `replyTo` is the task.
 */
export const ResultMeta = z.object({
  /** The task message this answers. */
  task: MessageId,
  /** The start of the task's text, so the lead knows which task this is. */
  title: z.string().max(TASK_TITLE_MAX * 4),
  outcome: TurnOutcome,
  /** Titles of other tasks the same turn carried: one answer covers them all. */
  alsoFor: z
    .array(z.string().max(TASK_TITLE_MAX * 4))
    .max(5)
    .optional(),
  /** The turn ended with a question to the lead or the person, so it is not done. */
  question: z.literal(true).optional(),
  /** The person typed this turn in the helper's window while the task was open. */
  afterPerson: z.literal(true).optional(),
  /** The tool did not say what the helper answered: the body is only a status. */
  noText: z.literal(true).optional(),
  /** Messages the helper sent the lead itself while on this task; the result is posted anyway. */
  alsoSent: z.number().int().positive().optional(),
});
export type ResultMeta = z.infer<typeof ResultMeta>;

export const messageEnvelopeShape = {
  id: MessageId,
  from: SessionId,
  to: Recipient,
  urgent: z.boolean().default(false),
  replyTo: MessageId.optional(),
  createdAt: IsoTimestamp,
  /** Sender name and CLI at send time. The daemon always sets them for session-sent messages; absent on daemon-made system messages. */
  /** A local session name, `<device>:<name>` for a session on another device, or `you` for the owner. */
  fromName: z.union([SessionName, RemoteSessionName, z.literal(OWNER_ALIAS)]).optional(),
  fromCli: CliKind.optional(),
  /** Sent "record only": stored and shown with the next turn, but it never wakes the recipient. */
  quiet: z.literal(true).optional(),
  /**
   * Set by the daemon on every message a session sends: true when the sender held the lead role at
   * send time. A message from the lead stays a task after the lead changed or while it is away; a
   * message the old lead sends after a swap is not one. Absent on older messages and on messages
   * from other computers: then the current holder decides.
   */
  fromLead: z.boolean().optional(),
  /** Set on a helper's result for a task (`ResultMeta`). */
  result: ResultMeta.optional(),
};

export const Message = z.discriminatedUnion("kind", [
  TextContent.extend(messageEnvelopeShape),
  HandoffContent.extend(messageEnvelopeShape),
  SystemContent.extend(messageEnvelopeShape),
]);
export type Message = z.infer<typeof Message>;
