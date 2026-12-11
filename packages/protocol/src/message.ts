import { z } from "zod";
import { MessageId, SessionId } from "./ids.js";
import {
  CliKind,
  IsoTimestamp,
  OWNER_ALIAS,
  RemoteSessionName,
  SESSION_NAME_PATTERN,
  SessionName,
  ToolWord,
} from "./primitives.js";
import { utf8ByteLength } from "./util.js";

export const TEXT_MAX_BYTES = 64 * 1024;

const boundedText = (maxBytes: number) =>
  z.string().refine((s) => utf8ByteLength(s) <= maxBytes, { message: `exceeds ${maxBytes} bytes` });

/**
 * A message recipient: a session id, a session name, `<device>:<name>`, a tool's name, or `you`
 * (the person).
 */
export const Recipient = z.union([
  z.literal(OWNER_ALIAS),
  SessionId,
  z.string().regex(SESSION_NAME_PATTERN),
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

/** Most characters of a helper's last answer a "finished" note carries. */
export const FINISHED_NOTE_MAX_CHARS = 2_000;

/** On the one note a helper's starter gets when the helper goes idle. */
export const FinishedMeta = z.object({
  outcome: TurnOutcome,
  /** The answer was longer and was cut; the whole answer is on Conveno's screen. */
  cut: z.literal(true).optional(),
  /** The tool did not say what the helper answered: the body is only a status line. */
  noText: z.literal(true).optional(),
});
export type FinishedMeta = z.infer<typeof FinishedMeta>;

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
  /** Set on a helper's "finished" note (kind "text", from the helper, to the session that started it). */
  finished: FinishedMeta.optional(),
};

export const Message = z.discriminatedUnion("kind", [
  TextContent.extend(messageEnvelopeShape),
  HandoffContent.extend(messageEnvelopeShape),
  SystemContent.extend(messageEnvelopeShape),
]);
export type Message = z.infer<typeof Message>;
