import { describe, expect, it } from "vitest";
import { newMessageId, newSessionId } from "./ids.js";
import { parseIpcRequest } from "./ipc.js";
import {
  DELIVERY_STATES,
  deliveryWords,
  MessageStatus,
  NEED_TEXT_MAX,
  NEEDS_MAX_PER_SESSION,
  NeedAnswer,
  NeedsYou,
} from "./needs-you.js";
import { Session } from "./session.js";
import { sessionFixture } from "./test-utils.js";

const sessionId = newSessionId();
const req = (method: string, params: Record<string, unknown>) =>
  parseIpcRequest({ jsonrpc: "2.0", id: 1, method, params });

const need = {
  id: "perm-1",
  kind: "permission",
  text: "Run npm test",
  tool: "Bash",
  options: [
    { id: "allow", label: "Allow", effect: "allow_once" },
    { id: "reject", label: "Deny", effect: "deny" },
  ],
  answerable: "here",
  since: "2026-12-07T10:00:00.000Z",
};

describe("NeedsYou", () => {
  it("accepts a permission and fills defaults", () => {
    const n = NeedsYou.parse(need);
    expect(n.allowText).toBe(false);
    expect(
      NeedsYou.parse({ ...need, options: [{ id: "x", label: "X" }] }).options?.[0]?.effect,
    ).toBe("other");
  });

  it("rejects bad ids, empty or long text, and unknown kinds", () => {
    expect(NeedsYou.safeParse({ ...need, id: "has space" }).success).toBe(false);
    expect(NeedsYou.safeParse({ ...need, text: "" }).success).toBe(false);
    expect(NeedsYou.safeParse({ ...need, text: "x".repeat(NEED_TEXT_MAX + 1) }).success).toBe(
      false,
    );
    expect(NeedsYou.safeParse({ ...need, kind: "other" }).success).toBe(false);
    expect(NeedsYou.safeParse({ ...need, answerable: "phone" }).success).toBe(false);
  });

  it("rides on a session, at most a few at once", () => {
    const s = sessionFixture();
    expect(Session.parse({ ...s, needsYou: [need] }).needsYou?.[0]?.id).toBe("perm-1");
    const many = Array.from({ length: NEEDS_MAX_PER_SESSION + 1 }, (_, i) => ({
      ...need,
      id: `n${i}`,
    }));
    expect(Session.safeParse({ ...s, needsYou: many }).success).toBe(false);
    // Older daemons send no needsYou at all.
    expect(Session.parse(s).needsYou).toBeUndefined();
  });

  it("needs an option or text in an answer", () => {
    expect(NeedAnswer.safeParse({}).success).toBe(false);
    expect(NeedAnswer.safeParse({ optionId: "allow" }).success).toBe(true);
    expect(NeedAnswer.safeParse({ text: "use the staging db" }).success).toBe(true);
  });
});

describe("needs methods", () => {
  it("lets needs.set leave out the id", () => {
    const { id: _id, since: _since, ...rest } = need;
    expect(req("needs.set", { sessionId, need: rest }).ok).toBe(true);
    expect(req("needs.set", { sessionId, need: { ...rest, id: "q-7" } }).ok).toBe(true);
  });

  it("only takes an answer that says it came from the screen or a lead's question box", () => {
    const base = { sessionId, id: "perm-1", answer: { optionId: "allow" } };
    expect(req("needs.answer", { ...base, via: "tui" }).ok).toBe(true);
    expect(req("needs.answer", base).ok).toBe(false);
    expect(req("needs.answer", { ...base, via: "mcp" }).ok).toBe(false);
    const presentationId = "a".repeat(24);
    expect(req("needs.answer", { ...base, via: "lead-form", presentationId }).ok).toBe(true);
    expect(req("needs.answer", { ...base, via: "lead-form", presentationId: "x" }).ok).toBe(false);
  });

  it("presents a need without any answer in its params", () => {
    expect(req("needs.present", { sessionId }).ok).toBe(true);
    expect(req("needs.present", { sessionId, from: sessionId, id: "perm-1" }).ok).toBe(true);
    const r = req("needs.release", { sessionId, presentationId: "b".repeat(24) });
    expect(r.ok).toBe(true);
    expect(NeedsYou.safeParse({ ...need, askIn: sessionId }).success).toBe(true);
  });

  it("bounds needs.wait and defaults the clear reason", () => {
    expect(req("needs.wait", { sessionId, id: "a", timeoutMs: 300_000 }).ok).toBe(true);
    expect(req("needs.wait", { sessionId, id: "a", timeoutMs: 300_001 }).ok).toBe(false);
    const r = req("needs.clear", { sessionId });
    expect(r.ok && r.request.method === "needs.clear" && r.request.params.reason).toBe("cancelled");
  });
});

describe("delivery states", () => {
  it("lists the states in order of the spec", () => {
    expect([...DELIVERY_STATES]).toEqual([
      "stored",
      "delivered",
      "held",
      "refused",
      "unknown",
      "read",
    ]);
  });

  it("only lets adapters report what they can know", () => {
    const ids = [newMessageId()];
    for (const state of ["delivered", "held", "refused", "unknown"]) {
      expect(req("message.report", { sessionId, ids, state }).ok, state).toBe(true);
    }
    expect(req("message.report", { sessionId, ids, state: "read" }).ok).toBe(false);
    expect(req("message.report", { sessionId, ids, state: "stored" }).ok).toBe(false);
    expect(req("message.report", { sessionId, ids: [], state: "held" }).ok).toBe(false);
  });

  it("parses a status", () => {
    const s = MessageStatus.parse({
      id: newMessageId(),
      to: sessionId,
      state: "unknown",
      at: "2026-12-07T10:00:00.000Z",
      detail: "wake timed out",
    });
    expect(s.state).toBe("unknown");
    expect(req("message.status", { sessionId, ids: [s.id] }).ok).toBe(true);
  });
});

describe("deliveryWords", () => {
  it("has plain words for every state", () => {
    expect(DELIVERY_STATES.map((s) => deliveryWords(s))).toEqual([
      "Saved for its next turn",
      "Delivered",
      "Waiting until it's free",
      "Couldn't deliver",
      "Not sure it arrived",
      "Read",
    ]);
    expect(deliveryWords("refused", " not allowed ")).toBe("Couldn't deliver (not allowed)");
  });

  it("says what a held message waits for, and never doubles the full stop", () => {
    expect(deliveryWords("held", "Codex has it queued")).toBe("On hold (Codex has it queued)");
    expect(deliveryWords("held", "OpenCode shows it at its next step.")).toBe(
      "On hold (OpenCode shows it at its next step)",
    );
    expect(deliveryWords("held", "  ")).toBe("Waiting until it's free");
    expect(`${deliveryWords("unknown", "it did not answer.")}.`).not.toContain(".).");
  });
});
