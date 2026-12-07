import { evaluateLiveness, statusAfterLiveness } from "@conveno/core";
import type { SessionRow } from "../store.js";
import type { Daemon } from "./context.js";
import { emitSession } from "./events.js";
import { forgetNeeds } from "./needs.js";
import { syncObserved } from "./observe.js";
import { depart } from "./sessions.js";
import { retryDaemonWakes } from "./wake.js";

/**
 * An offline session is removed this long after it went offline. The grace lets a session whose
 * host process is still alive come back with a heartbeat. Sessions already offline when the daemon
 * starts are removed at once.
 */
export const OFFLINE_GRACE_MS = 60_000;
/**
 * A busy session whose hooks have said nothing for this long is set idle by the sweep: a turn the
 * CLI never reported ending (cancelled mid-turn, a crash of the turn) must not keep it busy forever.
 */
export const STUCK_BUSY_MS = 30 * 60_000;

/** Delete offline sessions and their mail. \`graceMs\` 0 removes every one at once. */
export function removeOffline(daemon: Daemon, graceMs: number): void {
  const nowMs = daemon.now().getTime();
  const gone = daemon.store.allSessions().filter((r) => {
    if (r.status !== "offline") return false;
    const since = daemon.offlineSince.get(r.id) ?? Date.parse(r.lastSeenAt);
    return nowMs - since >= graceMs;
  });
  if (gone.length === 0) return;
  daemon.store.tx(() => {
    for (const r of gone) daemon.store.deleteSession(r.id);
  });
  for (const r of gone) {
    daemon.listeners.delete(r.id);
    daemon.woken.delete(r.id);
    daemon.wokenAt.delete(r.id);
    daemon.interrupted.delete(r.id);
    daemon.wakersOff.delete(r.id);
    daemon.offlineSince.delete(r.id);
    daemon.attached.delete(r.id);
    daemon.hookAt.delete(r.id);
    daemon.lastSent.delete(r.id);
    daemon.modelLabels.delete(r.id);
    forgetNeeds(daemon, r.id);
  }
}

/** Remove every offline session at once. The daemon does this when it starts. */
export function removeAllOffline(daemon: Daemon): void {
  removeOffline(daemon, 0);
}

/** A busy session no hook has touched for `STUCK_BUSY_MS` is idle: its turn end never came. */
export function clearStuckBusy(daemon: Daemon, row: SessionRow, nowMs: number): void {
  if (row.status !== "busy") return;
  const last = daemon.hookAt.get(row.id) ?? Math.max(Date.parse(row.startedAt), daemon.startedMs);
  if (nowMs - last <= STUCK_BUSY_MS) return;
  daemon.store.updateSession(row.id, { status: "idle", turnHops: 0 });
  daemon.woken.delete(row.id);
  emitSession(daemon, row.id, "updated");
}

/**
 * A client that follows every event, such as the app, is connected. Short commands never
 * subscribe, so they do not keep the daemon up.
 */
function appOpen(daemon: Daemon): boolean {
  for (const c of daemon.conns) if (c.authed && c.sub && c.sub.sessionId === undefined) return true;
  return false;
}

export function sweep(daemon: Daemon): void {
  const nowMs = daemon.now().getTime();
  removeOffline(daemon, OFFLINE_GRACE_MS);
  retryDaemonWakes(daemon, nowMs);
  syncObserved(daemon);
  let online = 0;
  const rows = daemon.store.allSessions();
  for (const row of rows) {
    if (row.status === "offline") continue;
    // Sessions that outlived a daemon restart get one full window to heartbeat again.
    const lastSeenMs = Math.max(Date.parse(row.lastSeenAt), daemon.startedMs);
    const verdict = evaluateLiveness({ lastSeenMs, hostPid: row.hostPid }, nowMs, daemon.isAlive);
    if (statusAfterLiveness(row.status, verdict) === "offline") {
      depart(daemon, row.id, "offline");
      continue;
    }
    online++;
    const pids = daemon.attached.get(row.id);
    if (pids) for (const q of [...pids]) if (!daemon.isAlive(q)) pids.delete(q);
    clearStuckBusy(daemon, row, nowMs);
  }
  if (online > 0 || appOpen(daemon) || daemon.relay?.pairingActive()) {
    daemon.idleSince = nowMs;
  } else if (nowMs - daemon.idleSince >= daemon.idleExitMs) {
    daemon.requestIdleExit();
  }
}
