// Observers: what a CLI's own background server says about its conversations (Codex's app-server
// daemon). Read only. The daemon tells each observer which conversations to watch (its online
// sessions), turns "waiting in the window" into needs the person answers in that window, and
// marks a wake's messages delivered once the observer sees the turn start with them.

import { CLI_DESCRIPTORS, type ObservedThread, type ObserverSink } from "@conveno/core";
import type { CliKind, MessageId, SessionId } from "@conveno/protocol";
import type { Daemon } from "./context.js";
import { markRead, recordDelivery } from "./delivery.js";
import { emitSession } from "./events.js";
import { dropNeeds, needsOf, needsSet } from "./needs.js";
import { windowClosed, windowOpened } from "./windows.js";

/** Wakes remembered for confirmation, oldest dropped first. */
const WAKE_IDS_MAX = 1_000;
/** A wake not confirmed within this long is forgotten (it is still `held` or `unknown`). */
const WAKE_ID_TTL_MS = 24 * 60 * 60_000;

type Waiting = ObservedThread["waitingOn"][number];

/** The need id Conveno uses for one kind of wait, per session: replaced, never stacked. */
export const observedNeedId = (cli: string, w: Waiting): string => `${cli}-${w}`;

const nameOf = (cli: string): string => CLI_DESCRIPTORS.find((d) => d.id === cli)?.name ?? cli;

function needText(cli: string, w: Waiting): string {
  const name = nameOf(cli);
  return w === "approval"
    ? `${name} is waiting for your permission.`
    : `${name} has a question for you.`;
}

/** Online sessions of `cli` on conversation `nativeId`. */
function sessionsOn(daemon: Daemon, cli: string, nativeId: string) {
  return daemon.store
    .allSessions()
    .filter((r) => r.cli === cli && r.nativeId === nativeId && r.status !== "offline");
}

/** Show exactly the waits in `waiting` as needs of each session on the conversation. */
function applyWaits(daemon: Daemon, cli: string, nativeId: string, waiting: readonly Waiting[]) {
  for (const row of sessionsOn(daemon, cli, nativeId)) {
    let changed = false;
    for (const w of ["approval", "question"] as const) {
      const id = observedNeedId(cli, w);
      const has = needsOf(daemon, row.id).some((n) => n.id === id);
      if (waiting.includes(w) && !has) {
        try {
          needsSet(daemon, {
            sessionId: row.id as SessionId,
            need: {
              id,
              kind: w === "approval" ? "permission" : "question",
              text: needText(cli, w),
              allowText: false,
              answerable: "in-window",
            },
          });
        } catch (e) {
          // Full (8 needs) or gone offline: nothing more to show.
          daemon.log.error(`could not show that ${row.name} waits on the person`, e);
        }
      } else if (!waiting.includes(w) && has) {
        changed = dropNeeds(daemon, row.id, id) > 0 || changed;
      }
    }
    if (changed) emitSession(daemon, row.id, "updated");
  }
}

/** The observer saw a wake's text start a turn: its messages reached the agent. */
function confirmWake(daemon: Daemon, wakeId: string): void {
  const rec = daemon.wakeIds.get(wakeId);
  if (!rec) return;
  daemon.wakeIds.delete(wakeId);
  if (!daemon.store.getSession(rec.sessionId)) return;
  // The turn can start before the waker returns, so the messages may not be held yet: confirming
  // them now keeps a late "held" from moving them back.
  const pending = daemon.store
    .entries(rec.sessionId, { ids: rec.ids })
    .filter((e) => e.state === "delivered" && e.outcome !== "delivered")
    .map((e) => e.message.id);
  if (pending.length > 0) recordDelivery(daemon, rec.sessionId, pending, "delivered");
  // The wake's text started a turn, so the agent has read it.
  markRead(daemon, rec.sessionId, rec.ids as MessageId[]);
  // The wake became a turn: it no longer counts as stalled, whether or not a hook says so.
  const woken = daemon.woken.get(rec.sessionId);
  if (woken && [...woken].every((m) => rec.ids.includes(m as MessageId))) {
    daemon.woken.delete(rec.sessionId);
    daemon.wokenAt.delete(rec.sessionId);
  }
  emitSession(daemon, rec.sessionId, "updated");
}

function sinkFor(daemon: Daemon, cli: CliKind): ObserverSink {
  const guard = (f: () => void): void => {
    if (daemon.stopping) return;
    try {
      f();
    } catch (e) {
      daemon.log.error(`${cli} observer report failed`, e);
    }
  };
  return {
    thread: (t) => guard(() => applyWaits(daemon, cli, t.nativeId, t.active ? t.waitingOn : [])),
    threadGone: (nativeId) => guard(() => applyWaits(daemon, cli, nativeId, [])),
    threadOpened: (t) => guard(() => windowOpened(daemon, cli, t)),
    threadClosed: (nativeId) => guard(() => windowClosed(daemon, cli, nativeId)),
    wakeStarted: (_nativeId, wakeId) => guard(() => confirmWake(daemon, wakeId)),
    log: (line) => daemon.log.note(`${cli} observer: ${line}`),
  };
}

/** Start every observer and give it its first watch list. */
export function startObservers(daemon: Daemon): void {
  for (const [cli, o] of Object.entries(daemon.observers)) {
    try {
      o?.start(sinkFor(daemon, cli as CliKind));
    } catch (e) {
      daemon.log.error(`${cli} observer did not start`, e);
    }
  }
  syncObserved(daemon);
}

export async function stopObservers(daemon: Daemon): Promise<void> {
  await Promise.all(Object.values(daemon.observers).map((o) => o?.stop().catch(() => undefined)));
}

/** Tell each observer which conversations to watch, when that changed. Cheap; call freely. */
export function syncObserved(daemon: Daemon): void {
  if (daemon.stopping) return;
  const entries = Object.entries(daemon.observers);
  if (entries.length === 0) return;
  const rows = daemon.store.allSessions();
  for (const [cli, o] of entries) {
    if (!o) continue;
    const ids = [
      ...new Set(
        rows
          .filter((r) => r.cli === cli && r.status !== "offline" && r.nativeId !== undefined)
          .map((r) => r.nativeId as string),
      ),
    ].sort();
    // A session whose window closed while its host (Codex's shared server) runs on still counts:
    // that server is where the next window, a spawned one too, shows up.
    const online = rows.filter(
      (r) =>
        r.cli === cli &&
        (r.status !== "offline" ||
          (r.retiredAt === undefined && r.hostPid !== undefined && daemon.isAlive(r.hostPid))),
    ).length;
    const key = `${online}\n${ids.join("\n")}`;
    if (daemon.observedWatch.get(cli) === key) continue;
    daemon.observedWatch.set(cli, key);
    try {
      o.watch(ids, { online });
    } catch (e) {
      daemon.log.error(`${cli} observer watch failed`, e);
    }
  }
}

/**
 * Remember a wake so its observer can confirm it. Called before the wake is handed over, since the
 * turn can start before the waker returns. Old and excess ones are dropped.
 */
export function rememberWake(
  daemon: Daemon,
  wakeId: string,
  sessionId: SessionId,
  ids: readonly MessageId[],
): void {
  const nowMs = daemon.now().getTime();
  for (const [k, v] of daemon.wakeIds) {
    if (nowMs - v.atMs > WAKE_ID_TTL_MS || daemon.wakeIds.size >= WAKE_IDS_MAX) {
      daemon.wakeIds.delete(k);
    } else break;
  }
  daemon.wakeIds.set(wakeId, { sessionId, ids: [...ids], atMs: nowMs });
}

/** A wake that was not handed over after all: nothing to confirm. */
export function forgetWake(daemon: Daemon, wakeId: string): void {
  daemon.wakeIds.delete(wakeId);
}
