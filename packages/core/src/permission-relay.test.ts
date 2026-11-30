import { newSessionId, newTicketId, type Session, type Ticket } from "@conveno/protocol";
import { describe, expect, it, vi } from "vitest";
import type { HookContext } from "./adapter.js";
import { formatPermissionDecision, isPermissionHook, relayPermission } from "./permission-relay.js";

const sid = newSessionId();
const session = { id: sid } as Session;

function ticket(over: Partial<Ticket> = {}): Ticket {
  return {
    id: newTicketId(),
    fromSession: sid,
    toSession: newSessionId(),
    kind: "permission",
    question: "q",
    status: "open",
    createdAt: new Date().toISOString(),
    ...over,
  } as Ticket;
}

function ctxWith(client: Record<string, unknown>): HookContext {
  return { hostPid: 1, client: client as never };
}

/** A clock the fake sleep moves, so waits take no real time. */
function fakeTime() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("isPermissionHook", () => {
  it("knows the events that may wait", () => {
    expect(isPermissionHook("claude", "PermissionRequest")).toBe(true);
    expect(isPermissionHook("codex", "PermissionRequest")).toBe(true);
    expect(isPermissionHook("claude", "SessionStart")).toBe(false);
    expect(isPermissionHook("cursor", "PermissionRequest")).toBe(false);
    expect(isPermissionHook(undefined, undefined)).toBe(false);
  });
});

describe("formatPermissionDecision", () => {
  it("prints the decision object both CLIs read", () => {
    expect(JSON.parse(formatPermissionDecision("allow", "PermissionRequest"))).toEqual({
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow" },
      },
    });
    const deny = JSON.parse(formatPermissionDecision("deny", "PermissionRequest"));
    expect(deny.hookSpecificOutput.decision.behavior).toBe("deny");
    expect(deny.hookSpecificOutput.decision.message).toContain("orchestrator");
    // Fields Codex reads as errors, and Claude as stop signals, are never printed.
    expect(JSON.stringify(deny)).not.toMatch(/updatedInput|updatedPermissions|interrupt/);
  });
});

describe("relayPermission", () => {
  const call = { tool: "Bash", command: "pnpm test", cwd: "/r" };

  it("returns null when no session owns the host process, and never throws", async () => {
    const none = ctxWith({ "session.byHost": async () => ({ session: null }) });
    expect(await relayPermission(none, call)).toBeNull();
    const boom = ctxWith({
      "session.byHost": async () => {
        throw new Error("no daemon");
      },
    });
    expect(await relayPermission(boom, call)).toBeNull();
  });

  it("returns null without waiting when the daemon keeps the request local", async () => {
    const list = vi.fn();
    const ctx = ctxWith({
      "session.byHost": async () => ({ session }),
      "permission.request": async () => ({ relay: false, reason: "off" }),
      "ticket.list": list,
    });
    expect(await relayPermission(ctx, call)).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("sends the call and returns the orchestrator's answer", async () => {
    const t = ticket();
    const request = vi.fn(async () => ({ relay: true, ticket: t }));
    let polls = 0;
    const ctx = ctxWith({
      "session.byHost": async () => ({ session }),
      "permission.request": request,
      "ticket.list": async () => ({
        tickets: [
          ++polls < 3 ? t : { ...t, status: "answered", answer: "allow", answeredBy: "human" },
        ],
        openCount: 1,
      }),
    });
    const time = fakeTime();
    expect(await relayPermission(ctx, call, { ...time, pollMs: 100 })).toBe("allow");
    expect(polls).toBe(3);
    expect(request).toHaveBeenCalledWith({
      sessionId: sid,
      tool: "Bash",
      command: "pnpm test",
      cwd: "/r",
    });
  });

  it("returns deny, and treats any other answer text as no decision", async () => {
    const t = ticket();
    const make = (answer: string) =>
      ctxWith({
        "session.byHost": async () => ({ session }),
        "permission.request": async () => ({ relay: true, ticket: t }),
        "ticket.list": async () => ({
          tickets: [{ ...t, status: "answered", answer, answeredBy: "human" }],
          openCount: 0,
        }),
      });
    expect(await relayPermission(make(" DENY "), call)).toBe("deny");
    expect(await relayPermission(make("yes please"), call)).toBeNull();
  });

  it("cancels the ticket and returns null when time runs out", async () => {
    const t = ticket();
    const cancel = vi.fn(async () => ({ ticket: { ...t, status: "cancelled" } }));
    const ctx = ctxWith({
      "session.byHost": async () => ({ session }),
      "permission.request": async () => ({ relay: true, ticket: t }),
      "ticket.list": async () => ({ tickets: [t], openCount: 1 }),
      "ticket.cancel": cancel,
    });
    const time = fakeTime();
    expect(await relayPermission(ctx, call, { ...time, waitMs: 1_000, pollMs: 250 })).toBeNull();
    expect(time.now()).toBeGreaterThanOrEqual(1_000);
    expect(cancel).toHaveBeenCalledWith({ sessionId: sid, ticketId: t.id });
  });

  it("returns null when the ticket was cancelled or expired meanwhile", async () => {
    const t = ticket();
    for (const status of ["cancelled", "expired"] as const) {
      const ctx = ctxWith({
        "session.byHost": async () => ({ session }),
        "permission.request": async () => ({ relay: true, ticket: t }),
        "ticket.list": async () => ({ tickets: [{ ...t, status }], openCount: 0 }),
      });
      expect(await relayPermission(ctx, call)).toBeNull();
    }
  });
});
