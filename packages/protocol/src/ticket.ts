import { z } from "zod";
import { MessageId, SessionId, TicketId } from "./ids.js";
import { IsoTimestamp } from "./primitives.js";

export const TICKET_STATUSES = ["open", "answered", "cancelled", "expired"] as const;
export const TicketStatus = z.enum(TICKET_STATUSES);
export type TicketStatus = z.infer<typeof TicketStatus>;

/** `question` is free text from an agent. `permission` is a relayed tool permission request. */
export const TICKET_KINDS = ["question", "permission"] as const;
export const TicketKind = z.enum(TICKET_KINDS);
export type TicketKind = z.infer<typeof TicketKind>;

/** The two answers a `permission` ticket takes. */
export const PERMISSION_ANSWERS = ["allow", "deny"] as const;

/** Who answered: a session, or the person at the terminal (`conveno answer`). */
export const HUMAN_ANSWERER = "human";
export const Answerer = z.union([SessionId, z.literal(HUMAN_ANSWERER)]);
export type Answerer = z.infer<typeof Answerer>;

/**
 * A question routed to another session, the orchestrator by default.
 *
 * Rule: a ticket never turns into an answer by itself. An `open` ticket stays open until it is
 * answered or cancelled, or until it expires (`expired` carries no answer). Conveno never
 * auto-answers and never auto-approves; the asking CLI keeps its own native prompt meanwhile.
 */
export const Ticket = z
  .object({
    id: TicketId,
    fromSession: SessionId,
    /** The session the ticket was addressed to when it was created. */
    toSession: SessionId,
    kind: TicketKind.default("question"),
    question: z.string().min(1).max(8_000),
    options: z.array(z.string().min(1).max(500)).min(1).max(20).optional(),
    status: TicketStatus,
    answer: z.string().optional(),
    answeredBy: Answerer.optional(),
    /** The `answer` message the daemon queued for the asker, when it did. */
    answerMessageId: MessageId.optional(),
    createdAt: IsoTimestamp,
    answeredAt: IsoTimestamp.optional(),
    /** After this time an open ticket expires. */
    expiresAt: IsoTimestamp.optional(),
  })
  .superRefine((t, ctx) => {
    if (t.status === "answered") {
      for (const f of ["answer", "answeredBy", "answeredAt"] as const) {
        if (t[f] === undefined) {
          ctx.addIssue({ code: "custom", path: [f], message: `required when status is answered` });
        }
      }
    } else if (t.answer !== undefined || t.answeredBy !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["answer"],
        message: "answer fields are only allowed when status is answered",
      });
    }
  });
export type Ticket = z.infer<typeof Ticket>;
