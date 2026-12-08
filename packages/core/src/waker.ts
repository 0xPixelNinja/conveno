import { randomBytes } from "node:crypto";
import { type Message, RpcErrorCode, type Session, type SessionId } from "@conveno/protocol";
import type { ConvenoClient } from "./client.js";
import { formatContinuation } from "./message-format.js";

/**
 * Why a waker stopped:
 * - `aborted`: its signal fired.
 * - `superseded`: a newer listener of the same session took over.
 * - `offline`: the session went offline or the daemon forgot it.
 * - `host_exited`: `isHostAlive` said the CLI is gone.
 * - `timeout`: `maxMs` passed.
 * - `disconnected`: the daemon could not be reached (`runWaker` retries instead of stopping).
 */
export type WakeStop =
  | "aborted"
  | "superseded"
  | "offline"
  | "host_exited"
  | "timeout"
  | "disconnected";

/** Messages the daemon handed a waker, marked delivered. The session is busy until the turn ends. */
export interface WakeBatch {
  messages: Message[];
  /** The framed prompt to wake the CLI with (`formatContinuation`). */
  text: string;
  /** Messages still queued after this batch. */
  remaining: number;
  orchestrator: SessionId | null;
}

export type WakeResult = { ok: true; batch: WakeBatch } | { ok: false; reason: WakeStop };

export interface WaitForWakeOptions {
  /** Keep one client per waker: a connection holds one event subscription. */
  client: ConvenoClient;
  sessionId: SessionId;
  /** Default: random. The newest listener of a session wins. */
  listenerId?: string;
  /**
   * The conversation this waker serves. Once the session has moved to another one, the daemon
   * calls the waker superseded and it stops.
   */
  nativeId?: string;
  signal?: AbortSignal;
  /** Ask the daemon again this often even without an event. Default 30 s. */
  pollMs?: number;
  /** Give up after this long. Default: no limit. */
  maxMs?: number;
  /** Stop when this returns false (the CLI exited). Checked every `hostCheckMs`. */
  isHostAlive?: () => boolean;
  /** Default 2 s. */
  hostCheckMs?: number;
  /**
   * Character budget of the batch's `text`, for a CLI that caps what it shows (`turn.wake`'s
   * `maxChars`). The rest stays queued for the next batch. Default: no budget.
   */
  maxChars?: number;
  /** The batch is posted to Claude Code's inbox: frame the user's messages for that (`formatContinuation`). */
  claudeInbox?: boolean;
}

export interface RunWakerOptions extends WaitForWakeOptions {
  /**
   * Put the batch in front of the agent so a turn starts. False or a throw means no turn started:
   * the messages are requeued and the waker tries again after `retryMs`.
   */
  inject(text: string, messages: Message[], batch: WakeBatch): Promise<boolean>;
  /** First wait after a failed inject or a lost connection; doubles up to 60 s. Default 5 s. */
  retryMs?: number;
  /** Called after each inject attempt. */
  onBatch?(batch: WakeBatch, injected: boolean): void;
}

/**
 * What came of a daemon wake. `queued`: the CLI took the text, the messages stay delivered.
 * `unknown`: no answer in time, so the CLI may have taken it; the messages stay delivered rather
 * than risk a second copy. `unsupported`: this CLI cannot be woken this way (missing or too old),
 * so the daemon stops asking. `failed`: the daemon tries again later. `closed`: the window is gone
 * (the CLI's server still holds the conversation): the daemon takes the session offline and the
 * messages wait for the window to come back.
 */
export type WakeOutcome = "queued" | "unknown" | "unsupported" | "failed" | "closed";

/**
 * What runs a CLI's idle wake from inside the daemon, for a CLI woken by running a command (Codex
 * `codex queue`). On `unsupported`, `failed` or a throw the daemon requeues the messages.
 */
export type DaemonWake = (a: {
  session: Session;
  text: string;
  messages: Message[];
  nativeId?: string;
  /**
   * Chosen by the daemon for this wake ([A-Za-z0-9_-], up to 64). A waker that can tag the text
   * with it (Codex: `clientUserMessageId`) lets the CLI's observer confirm the turn started
   * (`ObserverSink.wakeStarted`).
   */
  wakeId?: string;
  /**
   * The person interrupted the session's last turn, so the CLI keeps queued input until the person
   * types (Codex). A waker that can start a turn another way does that.
   */
  interrupted?: boolean;
}) => Promise<WakeOutcome>;

const DEFAULT_POLL_MS = 30_000;
const DEFAULT_HOST_CHECK_MS = 2_000;
const DEFAULT_RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;
/** `message.requeue` takes at most this many ids per call. */
const REQUEUE_CHUNK = 100;

const isNotFound = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === RpcErrorCode.NotFound;

/** A listener on one session: one event subscription, reused across batches. */
function openWatch(o: WaitForWakeOptions) {
  const { client, sessionId: id, signal } = o;
  const pollMs = o.pollMs ?? DEFAULT_POLL_MS;
  const hostCheckMs = o.hostCheckMs ?? DEFAULT_HOST_CHECK_MS;
  const deadline = o.maxMs === undefined ? Infinity : Date.now() + o.maxMs;
  const listenerId = o.listenerId ?? randomBytes(12).toString("base64url");
  let subscribed = false;

  // An event that arrives while `turn.wake` is in flight must not be lost: it sets `dirty`.
  let dirty = false;
  let poke: (() => void) | undefined;
  const off = client.onEvent((e) => {
    if (
      e.event === "message.received" ||
      (e.event === "session.updated" && e.data.session.id === id)
    ) {
      dirty = true;
      poke?.();
    }
  });

  const stopped = (): WakeStop | undefined => {
    if (signal?.aborted) return "aborted";
    if (Date.now() >= deadline) return "timeout";
    if (o.isHostAlive && !o.isHostAlive()) return "host_exited";
    return undefined;
  };

  /** Wait `ms` (or for an event, with `onEvent`). Resolves "go", or why the waker must stop. */
  const pause = (ms: number, onEvent: boolean): Promise<"go" | WakeStop> =>
    new Promise((resolve) => {
      const timers: NodeJS.Timeout[] = [];
      const done = (v: "go" | WakeStop) => {
        // clearTimeout also clears an interval in Node.
        for (const t of timers) clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
        poke = undefined;
        resolve(v);
      };
      const onAbort = () => done("aborted");
      signal?.addEventListener("abort", onAbort);
      if (onEvent) poke = () => done("go");
      timers.push(setTimeout(() => done("go"), Math.min(ms, Math.max(0, deadline - Date.now()))));
      timers.push(
        setInterval(() => {
          const s = stopped();
          if (s) done(s);
        }, hostCheckMs),
      );
      const s = stopped();
      if (s) done(s);
    });

  async function next(): Promise<WakeResult> {
    try {
      if (!subscribed) {
        await client["events.subscribe"]({
          sessionId: id,
          topics: ["message.received", "session.updated"],
        });
        subscribed = true;
      }
      for (;;) {
        const s = stopped();
        if (s) return { ok: false, reason: s };
        dirty = false;
        const r = await client["turn.wake"]({
          sessionId: id,
          listenerId,
          ...(o.nativeId === undefined ? {} : { nativeId: o.nativeId }),
          ...(o.maxChars === undefined ? {} : { maxChars: o.maxChars }),
        });
        if (r.superseded) return { ok: false, reason: "superseded" };
        if (r.messages.length > 0) {
          return {
            ok: true,
            batch: {
              messages: r.messages,
              text: formatContinuation(
                r.messages,
                r.orchestrator,
                r.remaining,
                o.claudeInbox ? { claudeInbox: true } : {},
              ),
              remaining: r.remaining,
              orchestrator: r.orchestrator,
            },
          };
        }
        if (dirty) continue;
        const p = await pause(pollMs, true);
        if (p !== "go") return { ok: false, reason: p };
      }
    } catch (e) {
      return { ok: false, reason: isNotFound(e) ? "offline" : "disconnected" };
    }
  }

  return { next, pause, close: off };
}

/**
 * Wait for one batch: the daemon hands this session messages through `turn.wake` (session idle,
 * wake limit not reached), marked delivered. Reacts to events for the session and also asks every
 * `pollMs`, so a missed event only delays a wake. Never throws.
 */
export async function waitForWake(o: WaitForWakeOptions): Promise<WakeResult> {
  const w = openWatch(o);
  try {
    return await w.next();
  } finally {
    w.close();
  }
}

/** Put delivered messages back to queued. Best effort. */
export async function requeueMessages(
  client: ConvenoClient,
  sessionId: SessionId,
  messages: readonly Message[],
): Promise<void> {
  const ids = messages.map((m) => m.id);
  for (let i = 0; i < ids.length; i += REQUEUE_CHUNK) {
    try {
      await client["message.requeue"]({ sessionId, ids: ids.slice(i, i + REQUEUE_CHUNK) });
    } catch {
      // An older daemon has no requeue; the messages stay in the inbox as delivered.
    }
  }
}

/**
 * The shared idle-wake loop for a long-lived waker process (an extension, a sidecar, `conveno
 * watch`): wait for a batch, `inject` it, and on failure requeue it and wait before trying again,
 * so a failed wake loses nothing. A lost connection is retried the same way. Returns why it
 * stopped; never throws.
 */
export async function runWaker(o: RunWakerOptions): Promise<WakeStop> {
  const base = o.retryMs ?? DEFAULT_RETRY_MS;
  let delay = base;
  const w = openWatch(o);
  const backoff = async (): Promise<WakeStop | undefined> => {
    const p = await w.pause(delay, false);
    delay = Math.min(delay * 2, Math.max(base, MAX_RETRY_MS));
    return p === "go" ? undefined : p;
  };
  try {
    for (;;) {
      const r = await w.next();
      if (!r.ok) {
        if (r.reason !== "disconnected") return r.reason;
        const s = await backoff();
        if (s) return s;
        continue;
      }
      let injected = false;
      try {
        injected = await o.inject(r.batch.text, r.batch.messages, r.batch);
      } catch {
        injected = false;
      }
      try {
        o.onBatch?.(r.batch, injected);
      } catch {
        // A throwing observer must not stop the waker.
      }
      if (injected) {
        delay = base;
        continue;
      }
      await requeueMessages(o.client, o.sessionId, r.batch.messages);
      const s = await backoff();
      if (s) return s;
    }
  } finally {
    w.close();
  }
}
