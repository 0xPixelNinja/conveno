/** Fakes shared by the app's tests. */
import type { ConvenoClient } from "@conveno/core";
import type { EventPayload, Message, Session, Ticket } from "@conveno/protocol";
import { OWNER_SESSION_ID } from "@conveno/protocol";
import { vi } from "vitest";

export const ID = (n: number): string => `1${String(n).padStart(25, "0")}`;
const ISO = "2026-11-27T14:00:00.000Z";

export function session(n: number, over: Partial<Session> = {}): Session {
  return {
    id: ID(n),
    name: `worker-${n}`,
    cli: "claude",
    deviceId: "dev",
    cwd: "/work",
    status: "idle",
    isOrchestrator: false,
    deliveryTier: "live",
    spawned: false,
    spawnDepth: 0,
    startedAt: ISO,
    lastSeenAt: ISO,
    ...over,
  } as unknown as Session;
}

export function ticket(n: number, over: Partial<Ticket> = {}): Ticket {
  return {
    id: ID(100 + n),
    fromSession: ID(1),
    toSession: OWNER_SESSION_ID,
    kind: "question",
    question: "Which branch?",
    status: "open",
    createdAt: ISO,
    ...over,
  } as unknown as Ticket;
}

export function message(n: number, over: Record<string, unknown> = {}): Message {
  return {
    id: ID(200 + n),
    kind: "text",
    from: ID(1),
    fromName: "worker-1",
    to: "you",
    urgent: false,
    createdAt: `2026-11-27T14:0${n}:00.000Z`,
    body: { text: `hello ${n}` },
    ...over,
  } as unknown as Message;
}

export interface FakeClient extends ConvenoClient {
  emit(e: EventPayload): void;
  calls: Record<string, ReturnType<typeof vi.fn>>;
  closed: boolean;
}

/** A daemon client that answers from the lists it is given. */
export function fakeClient(
  data: {
    sessions?: Session[];
    inbox?: Message[];
    tickets?: Ticket[];
    relay?: boolean;
    /** What the daemon has stored for `message.history`, oldest first. */
    history?: Message[];
  } = {},
): FakeClient {
  const handlers = new Set<(e: EventPayload) => void>();
  const calls: Record<string, ReturnType<typeof vi.fn>> = {};
  const answers: Record<string, (p: never) => unknown> = {
    "session.list": () => ({ sessions: data.sessions ?? [] }),
    "owner.inbox": () => ({ messages: data.inbox ?? [], unreadCount: (data.inbox ?? []).length }),
    "message.history": (p: { session: string; limit?: number; before?: string }) => {
      const limit = p.limit ?? 50;
      const mine = (data.history ?? []).filter(
        (m) => (m.from as string) === p.session || (m.to as string) === p.session,
      );
      const older = p.before ? mine.filter((m) => m.id < (p.before as string)) : mine;
      return { messages: older.slice(-limit), more: older.length > limit };
    },
    "ticket.list": (p: { status?: string }) => ({
      tickets: (data.tickets ?? []).filter((t) => !p.status || t.status === p.status),
      openCount: 0,
    }),
    "owner.ack": (p: { ids: string[] }) => ({ acked: p.ids.length }),
    "events.subscribe": () => ({ subscribed: [] }),
    "owner.send": (p: { to: string; text: string }) => ({
      message: message(9, {
        from: OWNER_SESSION_ID,
        fromName: "you",
        to: p.to,
        body: { text: p.text },
      }),
      delivery: "live",
      deliveredTo: { id: ID(1), name: p.to },
    }),
    "ticket.answer": (p: { ticketId: string; response: string }) => ({
      ticket: {
        ...(data.tickets ?? []).find((t) => t.id === p.ticketId),
        status: "answered",
        answer: p.response,
        answeredBy: "human",
        answeredAt: ISO,
      },
    }),
    "session.setAuto": (p: { session: string; auto: boolean }) => ({
      session: { ...(data.sessions ?? []).find((s) => s.id === p.session), auto: p.auto },
    }),
  };
  const client = new Proxy(
    {
      onEvent: (h: (e: EventPayload) => void) => {
        handlers.add(h);
        return () => handlers.delete(h);
      },
      close: async () => {
        (client as FakeClient).closed = true;
      },
      emit: (e: EventPayload) => {
        for (const h of handlers) h(e);
      },
      calls,
      closed: false,
    } as Record<string, unknown>,
    {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        if (prop === "then") return undefined;
        calls[prop] ??= vi.fn(async (p: never) => {
          if (prop.startsWith("relay.") || prop.startsWith("devices.")) {
            if (!data.relay) throw new Error("Method not found");
          }
          const answer = answers[prop];
          if (!answer) throw new Error(`fake client: ${prop} not set up`);
          return answer(p);
        });
        return calls[prop];
      },
    },
  ) as unknown as FakeClient;
  return client;
}

/**
 * Press a key until `check` passes. Ink attaches a component's key handler in an effect, after the
 * frame is drawn, so on a slow runner a key sent right after a new box appears can reach nobody.
 * A key that was handled changes what `check` sees, so it is never sent twice.
 */
export async function pressUntil(
  stdin: { write(data: string): void },
  key: string,
  check: () => void,
  tries = 10,
): Promise<void> {
  for (let i = 0; ; i++) {
    stdin.write(key);
    try {
      await vi.waitFor(check, { timeout: 500, interval: 10 });
      return;
    } catch (e) {
      if (i >= tries) throw e;
    }
  }
}

/**
 * Let React finish what is queued: effects after the last frame and the state updates they cause.
 * These run as tasks, so a few turns of the event loop drain them in order whatever the load.
 */
export async function flush(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r));
}

/** The place `text` first shows in `frame`, zero-based. Throws when it is not there. */
function findText(frame: string | undefined, text: string): { col: number; row: number } {
  const lines = (frame ?? "").split("\n");
  const row = lines.findIndex((l) => l.includes(text));
  if (row < 0) throw new Error(`"${text}" is not on screen:\n${frame}`);
  return { col: (lines[row] as string).indexOf(text), row };
}

/**
 * Click until `check` passes, the mouse twin of `pressUntil`. A mouse target is registered and
 * measured after the frame that shows it, so on a slow runner a click sent right then can hit
 * nothing. `where` is the text to click, found again in the current frame on every try (the layout
 * may have moved), or a fixed cell. A click that was handled changes what `check` sees, so it is
 * never sent twice.
 */
export async function clickUntil(
  stdin: { write(data: string): void },
  frame: () => string | undefined,
  where: string | { col: number; row: number },
  check: () => void,
  opts: { code?: number; dx?: number; tries?: number } = {},
): Promise<void> {
  const { code = 0, dx = 0, tries = 10 } = opts;
  for (let i = 0; ; i++) {
    // Targets register in effects after the frame. Let those run, or the click can land on
    // whatever is under the box that is not registered yet (an overlay's "outside" handler).
    await flush();
    let at: { col: number; row: number } | undefined;
    try {
      at = typeof where === "string" ? findText(frame(), where) : where;
    } catch (e) {
      // The text is not drawn yet: wait for it rather than counting a try.
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    stdin.write(`\x1b[<${code};${at.col + dx + 1};${at.row + 1}M`);
    try {
      await vi.waitFor(check, { timeout: 500, interval: 10 });
      return;
    } catch (e) {
      if (i >= tries) throw e;
    }
  }
}

/**
 * Wait until a mouse target of `kind` is registered and laid out under cell (x, y). Targets are
 * registered in an effect and measured after layout, so an event dispatched right after a frame
 * can find nothing. Nothing is dispatched here, so nothing can be sent twice.
 */
export async function hubReady(
  hub: { hit(kind: "click" | "wheel", x: number, y: number): unknown },
  kind: "click" | "wheel",
  x: number,
  y: number,
): Promise<void> {
  await vi.waitFor(
    () => {
      if (!hub.hit(kind, x, y)) throw new Error(`no ${kind} target at ${x},${y}`);
    },
    { timeout: 4000, interval: 10 },
  );
}
