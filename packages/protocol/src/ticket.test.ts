import { describe, expect, it } from "vitest";
import { newSessionId, newTicketId } from "./ids.js";
import { NOW } from "./test-utils.js";
import { Ticket } from "./ticket.js";

const open = () => ({
  id: newTicketId(),
  fromSession: newSessionId(),
  toSession: newSessionId(),
  question: "Delete the migration?",
  status: "open",
  createdAt: NOW,
});

describe("Ticket", () => {
  it("accepts an open ticket with options", () => {
    expect(Ticket.safeParse({ ...open(), options: ["yes", "no"] }).success).toBe(true);
  });

  it("accepts an answered ticket with all answer fields", () => {
    const t = {
      ...open(),
      status: "answered",
      answer: "no",
      answeredBy: newSessionId(),
      answeredAt: NOW,
    };
    expect(Ticket.safeParse(t).success).toBe(true);
  });

  it("requires answer fields when answered", () => {
    expect(Ticket.safeParse({ ...open(), status: "answered" }).success).toBe(false);
    expect(Ticket.safeParse({ ...open(), status: "answered", answer: "no" }).success).toBe(false);
  });

  it("forbids answer fields on open or cancelled tickets", () => {
    expect(Ticket.safeParse({ ...open(), answer: "sneaky" }).success).toBe(false);
    expect(
      Ticket.safeParse({ ...open(), status: "cancelled", answeredBy: newSessionId() }).success,
    ).toBe(false);
    expect(Ticket.safeParse({ ...open(), status: "cancelled" }).success).toBe(true);
  });

  it("rejects unknown status and empty question", () => {
    expect(Ticket.safeParse({ ...open(), status: "timed_out" }).success).toBe(false);
    expect(Ticket.safeParse({ ...open(), question: "" }).success).toBe(false);
  });

  it("accepts an expired ticket without an answer and rejects an answer on it", () => {
    expect(Ticket.safeParse({ ...open(), status: "expired" }).success).toBe(true);
    expect(Ticket.safeParse({ ...open(), status: "expired", answer: "late" }).success).toBe(false);
  });

  it("defaults the kind to question and takes a human answerer", () => {
    const q = Ticket.parse(open());
    expect(q.kind).toBe("question");
    const t = {
      ...open(),
      kind: "permission",
      status: "answered",
      answer: "deny",
      answeredBy: "human",
      answeredAt: NOW,
    };
    expect(Ticket.safeParse(t).success).toBe(true);
    expect(Ticket.safeParse({ ...t, kind: "other" }).success).toBe(false);
    expect(Ticket.safeParse({ ...t, answeredBy: "someone" }).success).toBe(false);
  });
});
