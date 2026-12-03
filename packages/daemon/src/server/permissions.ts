import { randomBytes } from "node:crypto";
import { ConvenoError } from "@conveno/core";
import {
  type IpcParams,
  type IpcResult,
  type Message,
  newMessageId,
  RpcErrorCode,
} from "@conveno/protocol";
import { DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { emitMessage } from "./events.js";
import { requireOnline } from "./sessions.js";

/** Permission requests one worker may have waiting at once. */
const MAX_ASKS_PER_WORKER = 5;

/**
 * A worker asks its spawner to allow a tool call. Resolves when the spawner answers, when
 * `timeoutMs` passes, or when the worker goes away. The request lives in memory only.
 */
export function permissionAsk(
  daemon: Daemon,
  p: IpcParams<"permission.ask">,
): Promise<IpcResult<"permission.ask">> {
  const worker = requireOnline(daemon, p.sessionId);
  const spawner = worker.spawnedBy ? daemon.store.getSession(worker.spawnedBy) : undefined;
  if (!spawner || spawner.status === "offline") {
    return Promise.resolve({ answer: "no_spawner" as const });
  }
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
  const what = `${p.title ?? "a tool call"} (${p.kind ?? "other"})`;
  const fallback = p.unanswered === "allow" ? "allow" : "deny";
  const at = daemon.iso();
  const m: Message = {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    to: spawner.id,
    kind: "system",
    body: {
      event: "permission.asked",
      detail: `${worker.name} wants to run: ${what}. Answer with the answer_permission tool: request ${id}, answer allow, always or deny. No answer in ${p.timeoutMs >= 60_000 && p.timeoutMs % 60_000 === 0 ? `${p.timeoutMs / 60_000} min` : `${Math.round(p.timeoutMs / 1000)} s`}: ${fallback}.`,
    },
    urgent: false,
    createdAt: at,
  };
  daemon.store.insertMessage(m, spawner.id, at);
  emitMessage(daemon, m, spawner.id);
  return new Promise((resolve) => {
    const timer = setTimeout(() => settleAsk(daemon, id, { answer: "unanswered" }), p.timeoutMs);
    timer.unref();
    daemon.asks.set(id, { worker: worker.id, spawner: spawner.id, resolve, timer });
  });
}

export function permissionAnswer(daemon: Daemon, p: IpcParams<"permission.answer">) {
  requireOnline(daemon, p.sessionId);
  const ask = daemon.asks.get(p.requestId);
  if (!ask) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `No permission request "${p.requestId}". It was already answered, or it expired.`,
    );
  }
  if (ask.spawner !== p.sessionId) {
    throw new ConvenoError(
      RpcErrorCode.PermissionRequired,
      `Only the session that spawned the worker can answer request "${p.requestId}".`,
    );
  }
  settleAsk(daemon, p.requestId, { answer: p.answer, by: p.sessionId });
  return { ok: true as const };
}

export function settleAsk(daemon: Daemon, id: string, result: IpcResult<"permission.ask">): void {
  const ask = daemon.asks.get(id);
  if (!ask) return;
  daemon.asks.delete(id);
  clearTimeout(ask.timer);
  ask.resolve(result);
}

/** The worker left: its waiting requests end as `worker_offline`. */
export function settleAsksOf(daemon: Daemon, worker: string): void {
  for (const [id, a] of daemon.asks)
    if (a.worker === worker) settleAsk(daemon, id, { answer: "worker_offline" });
}
