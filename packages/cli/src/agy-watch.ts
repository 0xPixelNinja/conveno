import { PERMISSION_NEED } from "@conveno/adapter-antigravity";
import type { ConvenoClient } from "@conveno/core";
import { NEED_TEXT_MAX } from "@conveno/protocol";
import { type AgyLogEvent, agyLogFollower, lastToolCall } from "./agy-log.js";

/**
 * What `conveno agy-relay` does besides waking the conversation: it reads agy's own log (see
 * `agy-log.ts`) for the two things a hook never reports.
 *
 * - A command permission prompt opened in the agy window: the session has a need, answerable
 *   `in-window`, until the prompt is answered or the turn is cancelled.
 * - A turn the person cancelled (declined a tool call, or pressed Esc): agy runs no Stop hook, so
 *   the session would stay busy and hold every message until the person typed. The turn ends here.
 *
 * Everything is per conversation: the log lines name the conversation, and the relay serves one.
 */

/** How often the log is read. */
const WATCH_POLL_MS = 1_000;
/**
 * How long after a cancel the turn is ended. A prompt the person types right after Esc starts a new
 * turn, and that one must stay busy: its log line, seen within this time, cancels the end.
 */
const CANCEL_SETTLE_MS = 1_500;

export interface WatchOptions {
  client: ConvenoClient;
  sessionId: string;
  conversationId: string;
  /** Antigravity's data folder, `ANTIGRAVITY_APP_DATA_DIR`. */
  appDataDir: string;
  /** The log the window's route names now: the follower switches when it changes. */
  logFile?: () => string | undefined;
  /** The agy process, to notice a newer log of its restarted language server. */
  pid?: number;
  signal: AbortSignal;
  pollMs?: number;
  settleMs?: number;
  now?: () => number;
}

const squash = (text: string): string => text.trim().replace(/\s+/g, " ");

const clip = (text: string, max: number): string => [...squash(text)].slice(0, max).join("");

/** The need's text: what agy asks to do, as the person should read it. */
export function permissionText(
  tool: string,
  call: { name: string; args: Record<string, unknown> } | undefined,
): string {
  const command = call?.args.CommandLine;
  if (typeof command === "string" && command.trim() !== "") {
    return `Antigravity wants to run: ${clip(command, NEED_TEXT_MAX - 40)}`;
  }
  return tool === ""
    ? "Antigravity is asking for permission."
    : `Antigravity wants to use ${clip(tool, 100)}.`;
}

/** Runs until `signal` aborts. Never throws: a daemon that has no needs or turns changes nothing. */
export async function watchConversation(o: WatchOptions): Promise<void> {
  const now = o.now ?? Date.now;
  const follower = agyLogFollower({
    appDataDir: o.appDataDir,
    conversationId: o.conversationId,
    ...(o.logFile ? { logFile: o.logFile } : {}),
    ...(o.pid !== undefined ? { pid: o.pid } : {}),
    now,
  });
  const pollMs = o.pollMs ?? WATCH_POLL_MS;
  const settleMs = o.settleMs ?? CANCEL_SETTLE_MS;
  let pendingStep: number | undefined;
  let endAt: number | undefined;

  const clearNeed = async (reason: "answered_elsewhere" | "cancelled"): Promise<void> => {
    if (pendingStep === undefined) return;
    pendingStep = undefined;
    try {
      await o.client["needs.clear"]({ sessionId: o.sessionId, id: PERMISSION_NEED, reason });
    } catch {
      // An older daemon has no needs.clear.
    }
  };

  const handle = async (e: AgyLogEvent): Promise<void> => {
    const ours = "conversationId" in e && e.conversationId === o.conversationId;
    if (e.kind === "confirm") {
      if (pendingStep === e.step) return;
      pendingStep = e.step;
      const call = await lastToolCall(o.appDataDir, o.conversationId);
      try {
        await o.client["needs.set"]({
          sessionId: o.sessionId,
          need: {
            id: PERMISSION_NEED,
            kind: "permission",
            text: permissionText(e.tool, call),
            allowText: false,
            answerable: "in-window",
            tool: clip(e.tool, 200) || "tool",
          },
        });
      } catch {
        // An older daemon has no needs.set.
      }
    } else if (e.kind === "answered") {
      if (e.step === pendingStep || ours) await clearNeed("answered_elsewhere");
      if (ours && !e.approved) endAt = now() + settleMs;
    } else if (e.kind === "cancel") {
      if (!ours) return;
      await clearNeed("cancelled");
      endAt = now() + settleMs;
    } else if (ours) {
      // A new prompt: the turn it starts is not the one that was cancelled.
      endAt = undefined;
    }
  };

  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      o.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });

  while (!o.signal.aborted) {
    try {
      for (const e of await follower.poll()) await handle(e);
      if (endAt !== undefined && now() >= endAt) {
        endAt = undefined;
        // Records that the turn is over without handing anything over; the waker then sends what waits.
        await o.client["turn.end"]({ sessionId: o.sessionId, allowContinue: false });
      }
    } catch {
      // The daemon is away or the session is gone: the relay loop handles that. Keep reading.
    }
    await wait(pollMs);
  }
  // The window or the relay ended: an open prompt is no longer waiting on anyone here.
  await clearNeed("cancelled");
}
