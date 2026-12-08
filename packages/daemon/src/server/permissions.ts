import { randomBytes } from "node:crypto";
import { ConvenoError, readSettings } from "@conveno/core";
import {
  type IpcParams,
  type IpcResult,
  LEAD_ALIAS,
  type Message,
  type NeedAnswer,
  type NeedsYou,
  newMessageId,
  OWNER_SESSION_ID,
  RpcErrorCode,
} from "@conveno/protocol";
import { DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { emitMessage, emitSession } from "./events.js";
import { orchestratorNow } from "./lead.js";
import { dropNeeds, needsSet } from "./needs.js";
import { requireOnline, resolveId } from "./sessions.js";

/** Permission requests one helper may have waiting at once. */
const MAX_ASKS_PER_WORKER = 5;

/** Is the setting on that lets the spawner answer for the person? Read on each use. */
function leadAnswers(daemon: Daemon): boolean {
  return (
    daemon.settingsPath !== undefined &&
    readSettings(daemon.settingsPath).leadAnswersHelpers === true
  );
}

/**
 * A helper asks for a tool call to be allowed. The person answers on Conveno's screen: the ask
 * becomes a need on the helper, and `needs.answer` settles it. With `leadAnswersHelpers` on, the
 * spawner is also told and may answer. Resolves when someone answers, when `timeoutMs` passes, or
 * when the helper goes away. The request lives in memory only.
 */
export function permissionAsk(
  daemon: Daemon,
  p: IpcParams<"permission.ask">,
): Promise<IpcResult<"permission.ask">> {
  const worker = requireOnline(daemon, p.sessionId);
  // The session it reports to: its spawner, or the lead it was handed to. Away is fine, the notice waits.
  const upstream = worker.reportsTo ? resolveId(daemon, worker.reportsTo) : undefined;
  const lead =
    leadAnswers(daemon) && upstream && upstream.retiredAt === undefined ? upstream : undefined;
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
  const needId = `ask-${id}`;
  needsSet(
    daemon,
    {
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
    },
    // The spawner's own "wants to run" notice says it already; do not tell the same lead twice.
    { noLeadNotice: lead !== undefined && orchestratorNow(daemon) === lead.id },
  );
  if (lead) tellAsked(daemon, lead.id, worker.name, id, what, p.timeoutMs, fallback);
  return new Promise((resolve) => {
    // No limit (`0`): nothing ends the wait but an answer, or the helper going away.
    const timer =
      p.timeoutMs > 0
        ? setTimeout(() => settleAsk(daemon, id, { answer: "unanswered" }), p.timeoutMs)
        : undefined;
    timer?.unref();
    daemon.asks.set(id, {
      worker: worker.id,
      ...(lead ? { spawner: lead.id } : {}),
      needId,
      what,
      fallback,
      ...(p.timeoutMs > 0 ? { deadlineMs: daemon.now().getTime() + p.timeoutMs } : {}),
      resolve,
      timer,
    });
  });
}

/**
 * The `permission.asked` notice to the session that may answer for the person. To the lead it is
 * addressed to `lead`, so it moves with the role in a swap.
 */
export function tellAsked(
  daemon: Daemon,
  to: string,
  workerName: string,
  id: string,
  what: string,
  timeoutMs: number,
  fallback: string,
): void {
  const at = daemon.iso();
  const left =
    timeoutMs <= 0
      ? undefined
      : timeoutMs >= 60_000 && timeoutMs % 60_000 === 0
        ? `${timeoutMs / 60_000} min`
        : `${Math.round(timeoutMs / 1000)} s`;
  const m: Message = {
    id: newMessageId(),
    from: DAEMON_SENDER_ID,
    to: daemon.store.holder() === to ? LEAD_ALIAS : (to as Message["from"]),
    kind: "system",
    body: {
      event: "permission.asked",
      detail: `${workerName} wants to run: ${what}. Answer with the answer_permission tool: request ${id}, answer allow, always or deny. ${left === undefined ? "It waits until it is answered." : `No answer in ${left}: ${fallback}.`}`,
    },
    urgent: false,
    createdAt: at,
  };
  daemon.store.insertMessage(m, to as Message["from"], at);
  emitMessage(daemon, m, to as Message["from"]);
}

export function permissionAnswer(daemon: Daemon, p: IpcParams<"permission.answer">) {
  requireOnline(daemon, p.sessionId);
  if (!leadAnswers(daemon)) {
    throw new ConvenoError(
      RpcErrorCode.PermissionRequired,
      "Only the user answers a helper's requests. They answer in Conveno.",
    );
  }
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
      `Only the session that spawned the helper can answer request "${p.requestId}".`,
    );
  }
  settleAsk(daemon, p.requestId, { answer: p.answer, by: p.sessionId });
  return { ok: true as const };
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
      by: OWNER_SESSION_ID,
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
