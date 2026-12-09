import { randomBytes } from "node:crypto";
import { ConvenoError } from "@conveno/core";
import {
  type IpcParams,
  type IpcResult,
  type NeedAnswer,
  type NeedsYou,
  RpcErrorCode,
} from "@conveno/protocol";
import type { Daemon } from "./context.js";
import { emitSession } from "./events.js";
import { dropNeeds, needsSet } from "./needs.js";
import { requireOnline } from "./sessions.js";

/** Permission requests one helper may have waiting at once. */
const MAX_ASKS_PER_WORKER = 5;

/**
 * A helper asks for a tool call to be allowed. The person answers on Conveno's screen: the ask
 * becomes a need on the helper, and `needs.answer` settles it. No session answers for the person.
 * Resolves when the person answers, when `timeoutMs` passes, or
 * when the helper goes away. The request lives in memory only.
 */
export function permissionAsk(
  daemon: Daemon,
  p: IpcParams<"permission.ask">,
): Promise<IpcResult<"permission.ask">> {
  const worker = requireOnline(daemon, p.sessionId);
  let mine = 0;
  for (const a of daemon.asks.values()) if (a.worker === worker.id) mine++;
  if (mine >= MAX_ASKS_PER_WORKER) {
    throw new ConvenoError(
      RpcErrorCode.LimitExceeded,
      `Session "${worker.name}" already has ${mine} permission requests waiting. Wait for an answer.`,
    );
  }
  let id = randomBytes(4).toString("base64url").slice(0, 6);
  while (daemon.asks.has(id)) id = randomBytes(4).toString("base64url").slice(0, 6);
  const needId = `ask-${id}`;
  needsSet(daemon, {
    sessionId: worker.id,
    need: {
      id: needId,
      kind: "permission",
      text: (p.title ?? "a tool call").slice(0, 2000),
      ...(p.kind ? { tool: p.kind } : {}),
      options: [
        { id: "allow", label: "Allow", effect: "allow_once" },
        { id: "always", label: "Always allow", effect: "allow_always" },
        { id: "deny", label: "Deny", effect: "deny" },
      ],
      allowText: false,
      answerable: "here",
      ...(p.timeoutMs > 0
        ? { expiresAt: new Date(daemon.now().getTime() + p.timeoutMs).toISOString() }
        : {}),
    },
  });
  return new Promise((resolve) => {
    // No limit (`0`): nothing ends the wait but an answer, or the helper going away.
    const timer =
      p.timeoutMs > 0
        ? setTimeout(() => settleAsk(daemon, id, { answer: "unanswered" }), p.timeoutMs)
        : undefined;
    timer?.unref();
    daemon.asks.set(id, {
      worker: worker.id,
      needId,
      resolve,
      timer,
    });
  });
}

export function settleAsk(daemon: Daemon, id: string, result: IpcResult<"permission.ask">): void {
  const ask = daemon.asks.get(id);
  if (!ask) return;
  daemon.asks.delete(id);
  if (ask.timer) clearTimeout(ask.timer);
  // However it ended, the person's screen stops showing it.
  if (ask.needId !== undefined && dropNeeds(daemon, ask.worker, ask.needId) > 0) {
    emitSession(daemon, ask.worker, "updated");
  }
  ask.resolve(result);
}

/** The person answered the need that shows a permission request: that settles the request. */
export function settleAskForNeed(
  daemon: Daemon,
  worker: string,
  need: NeedsYou,
  answer: NeedAnswer,
): void {
  for (const [id, a] of daemon.asks) {
    if (a.worker !== worker || a.needId !== need.id) continue;
    const effect = need.options?.find((o) => o.id === answer.optionId)?.effect;
    settleAsk(daemon, id, {
      answer: effect === "allow_once" || effect === "allow_always" ? effect : "deny",
    });
  }
}

/** The helper left: its waiting requests end as `worker_offline`. */
export function settleAsksOf(daemon: Daemon, worker: string): void {
  for (const [id, a] of daemon.asks)
    if (a.worker === worker) settleAsk(daemon, id, { answer: "worker_offline" });
}

/** The adapter cleared the need of its own request (a cancelled turn): the request ends unanswered. */
export function settleAsksWithoutNeed(daemon: Daemon, worker: string, needId?: string): void {
  for (const [id, a] of daemon.asks) {
    if (a.worker === worker && (needId === undefined || a.needId === needId)) {
      settleAsk(daemon, id, { answer: "unanswered" });
    }
  }
}
