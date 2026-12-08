import { randomBytes } from "node:crypto";
import { type ConvenoClient, type RunWakerOptions, runWaker, type WakeStop } from "@conveno/core";
import type { Message, SessionId } from "@conveno/protocol";

/**
 * Characters of one inbox message. Claude Code takes about a million; Conveno keeps a batch to what
 * a turn's prompt can sensibly carry, and the rest stays queued for the next batch.
 */
export const INBOX_MAX_CHARS = 50_000;
/** Posts in a row that fail before the inbox is given up for this process. */
export const INBOX_MAX_FAILURES = 3;
const RETRY_MS = 5_000;
/**
 * The `message.report` detail for a held batch: Claude Code keeps messages from other sessions
 * until the person lets them in from its window (or changes its setting). Shown as "On hold (...)".
 */
export const HELD_DETAIL = "Claude Code waits for your OK in its window";
/** The `message.report` detail for a refused batch, shown as "Couldn't deliver (...)". */
export const REFUSED_DETAIL = "Claude Code is set to turn away messages from other sessions";

/** Why the inbox waker stopped for good. */
export type InboxStop = WakeStop | "failed" | "held" | "stopped";

export interface InboxWakerOptions {
  /** A daemon connection of the waker's own: a connection holds one event subscription. */
  connect: () => Promise<ConvenoClient>;
  /** The session this server acts as right now (it can change: `session.bind`). */
  session: () => Promise<SessionId>;
  /**
   * Resolves once the session may be woken (the hook listener armed the inbox), or false when the
   * signal fired first. Unset: at once.
   */
  ready?: (signal: AbortSignal) => Promise<boolean>;
  /**
   * Hand one batch to Claude Code. False: not handed over (requeued). `held`: handed over, but no
   * turn started, so Claude Code keeps such messages from Claude: they are reported held, not
   * requeued, and the inbox is given up at once. `refused`: the same, but Claude Code drops them.
   * Either way the session is set idle again, since no turn is running.
   */
  post: (text: string, msgId: string) => Promise<boolean | "held" | "refused">;
  isHostAlive?: () => boolean;
  /** Called once, when the waker stops for good. */
  onStop?: (why: InboxStop) => void;
  retryMs?: number;
  /** The shared idle-wake loop. Tests replace it. */
  runWaker?: (o: RunWakerOptions) => Promise<WakeStop>;
}

export interface InboxWaker {
  /** The session id changed: wait on the new one. */
  restart(): void;
  stop(): Promise<void>;
}

/** Unique per post; Claude Code drops repeats it has seen. */
const msgIdFor = (messages: readonly Message[]): string =>
  `conveno-${messages[0]?.id ?? "batch"}-${randomBytes(6).toString("hex")}`;

/**
 * Wake the session through Claude Code's inbox for as long as this MCP server runs: wait for a batch
 * (the daemon's listener protocol, the same one the hook listener uses), post it, and on failure let
 * the shared loop requeue it. Stops for good when a newer listener takes the session over, the CLI
 * exits, or posts keep failing; `onStop` then lets the hook listener take over again.
 */
export function startInboxWaker(o: InboxWakerOptions): InboxWaker {
  const life = new AbortController();
  let round: AbortController | undefined;
  const retryMs = o.retryMs ?? RETRY_MS;
  const loop = o.runWaker ?? runWaker;
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (life.signal.aborted) return resolve();
      const t = setTimeout(resolve, ms);
      t.unref?.();
      life.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });

  const done = (async (): Promise<InboxStop> => {
    let client: ConvenoClient | undefined;
    let failures = 0;
    let gaveUp: "failed" | "held" | undefined;
    try {
      if (o.ready && !(await o.ready(life.signal))) return "stopped";
      while (!life.signal.aborted) {
        let sessionId: SessionId;
        try {
          sessionId = await o.session();
          client ??= await o.connect();
        } catch {
          await sleep(retryMs);
          continue;
        }
        const r = new AbortController();
        round = r;
        const reason = await loop({
          client,
          sessionId,
          signal: r.signal,
          maxChars: INBOX_MAX_CHARS,
          claudeInbox: true,
          retryMs,
          ...(o.isHostAlive ? { isHostAlive: o.isHostAlive } : {}),
          inject: async (text, messages) => {
            const res = await o.post(text, msgIdFor(messages)).catch(() => false);
            if (res === "held" || res === "refused") {
              // Claude Code has the messages but keeps them from Claude (or drops them). Not
              // requeued: it may still show them (the person approves, or a setting changes), and
              // they must not arrive twice. Reported so the sender sees it. No turn started, so
              // the session the hand-over marked busy is idle again, and the hook listener, which
              // waits for the inbox to be given up, wakes it for later messages.
              gaveUp = "held";
              r.abort();
              await client?.["message.report"]({
                sessionId,
                ids: messages.slice(0, 100).map((m) => m.id),
                state: res,
                detail: res === "refused" ? REFUSED_DETAIL : HELD_DETAIL,
              }).catch(() => undefined);
              try {
                await client?.["session.setStatus"]({ sessionId, status: "idle" });
              } catch {
                // The daemon sets it idle itself when the session's hooks stay quiet.
              }
              return true;
            }
            const ok = res === true;
            failures = ok ? 0 : failures + 1;
            if (failures >= INBOX_MAX_FAILURES) {
              gaveUp = "failed";
              r.abort();
            }
            return ok;
          },
        });
        if (life.signal.aborted) return "stopped";
        if (gaveUp) return gaveUp;
        if (reason === "superseded" || reason === "host_exited") return reason;
        // Aborted by `restart`: go round with the new session id.
        if (reason === "aborted") continue;
        // offline, timeout, disconnected: the daemon lost the session or restarted. The heartbeat
        // registers it again; look again with a fresh connection.
        await client.close().catch(() => undefined);
        client = undefined;
        await sleep(retryMs);
      }
      return "stopped";
    } finally {
      await client?.close().catch(() => undefined);
    }
  })().then((why) => {
    o.onStop?.(why);
    return why;
  });

  return {
    restart() {
      round?.abort();
    },
    async stop() {
      life.abort();
      round?.abort();
      await done;
    },
  };
}
