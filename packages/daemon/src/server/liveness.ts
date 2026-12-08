import {
  AWAY_TO_OFFLINE_MS,
  clockJumped,
  evaluateLiveness,
  HEARTBEAT_INTERVAL_MS,
  OFFLINE_AFTER_MS,
} from "@conveno/core";
import type { SessionRow } from "../store.js";
import { merge } from "./binding.js";
import type { Daemon } from "./context.js";
import { forgetTarget, forgetWatcher } from "./done.js";
import { emit, emitSession } from "./events.js";
import { leadName, logLead } from "./lead.js";
import { forgetNeeds } from "./needs.js";
import { syncObserved } from "./observe.js";
import { moveTask } from "./results.js";
import { ALIAS_MS, depart, markAway, samePath } from "./sessions.js";
import { replayTurnSpool } from "./turn-spool.js";
import { retryDaemonWakes } from "./wake.js";
import { sweepWindows, touchWindows } from "./windows.js";

/** Offline sessions with unread mail are kept this long (PROTOCOL.md, daemon limits). */
export const KEEP_WITH_MAIL_MS = 7 * 24 * 60 * 60_000;
/** Offline sessions without unread mail are kept this long. */
export const KEEP_WITHOUT_MAIL_MS = 24 * 60 * 60_000;
/** An offline session replaced by a newer live one (same name, CLI and repo) goes after this long. */
export const KEEP_REPLACED_MS = 5 * 60_000;
/**
 * A busy session whose hooks have said nothing for this long is set idle by the sweep: a turn the
 * CLI never reported ending (cancelled mid-turn, a crash of the turn) must not keep it busy forever.
 */
export const STUCK_BUSY_MS = 30 * 60_000;
/** The sweep period the daemon runs with unless told otherwise. */
export const DEFAULT_SWEEP_MS = 15_000;

/** When `row` went offline: in memory while the daemon runs, its last heartbeat after a restart. */
function offlineSinceOf(daemon: Daemon, row: SessionRow): number {
  return daemon.offlineSince.get(row.id) ?? Date.parse(row.lastSeenAt);
}

/** The newer live session that took over `row`'s name in the same CLI and repo, if any. */
function replacementOf(rows: SessionRow[], row: SessionRow): SessionRow | undefined {
  return rows.find(
    (r) =>
      r.id !== row.id &&
      r.status !== "offline" &&
      r.name === row.name &&
      r.cli === row.cli &&
      (r.repoRoot ?? r.cwd) === (row.repoRoot ?? row.cwd) &&
      r.startedAt >= row.startedAt,
  );
}

/**
 * Delete offline sessions as PROTOCOL.md promises: with unread mail after 7 days offline, without
 * after 24 hours, and one a newer live session replaced (same name, CLI and repo) after 5 minutes,
 * once its unread mail moved to the replacement, which its id then names. The lead is kept while it
 * holds the role, up to the 7 days. Runs at every sweep and at start; nothing else deletes a session
 * except the person.
 */
export function pruneRetention(daemon: Daemon): void {
  const nowMs = daemon.now().getTime();
  const rows = daemon.store.allSessions();
  const holder = daemon.store.holder();
  const gone: { row: SessionRow; into?: SessionRow }[] = [];
  for (const r of rows) {
    if (r.status !== "offline") continue;
    const since = offlineSinceOf(daemon, r);
    const unread = daemon.store.unreadCount(r.id);
    const into = r.id === holder ? undefined : replacementOf(rows, r);
    if (into && nowMs - since >= KEEP_REPLACED_MS) {
      gone.push({ row: r, into });
      continue;
    }
    const keep = unread > 0 || r.id === holder ? KEEP_WITH_MAIL_MS : KEEP_WITHOUT_MAIL_MS;
    if (nowMs - since >= keep) gone.push({ row: r });
  }
  daemon.store.pruneAliases(daemon.iso());
  if (gone.length === 0) return;
  const until = new Date(nowMs + ALIAS_MS).toISOString();
  let vacated = false;
  daemon.store.tx(() => {
    for (const { row, into } of gone) {
      if (into) {
        // Mail goes with the window's name, but a notice about the old session's role is the old
        // session's: it must not tell the new window it lost a role it never had.
        const own = daemon.store
          .entries(row.id)
          .filter(
            (e) =>
              !(e.message.kind === "system" && e.message.body.event.startsWith("orchestrator.")),
          )
          .map((e) => e.message.id);
        daemon.store.moveEntries(row.id, into.id, own);
        daemon.store.setAlias(row.id, into.id, until);
      }
      if (row.id === holder) {
        daemon.store.setHolder(null, "pruned", daemon.iso());
        vacated = true;
      }
      daemon.store.deleteSession(row.id);
    }
  });
  if (vacated) {
    logLead(daemon, leadName(daemon, holder), holder, null, "pruned");
    emit(daemon, {
      event: "orchestrator.changed",
      data: { orchestrator: null, previous: holder, epoch: daemon.store.leadEpoch() },
    });
  }
  for (const { row: r, into } of gone) {
    daemon.listeners.delete(r.id);
    daemon.woken.delete(r.id);
    daemon.wokenAt.delete(r.id);
    daemon.interrupted.delete(r.id);
    daemon.wakersOff.delete(r.id);
    daemon.offlineSince.delete(r.id);
    daemon.attached.delete(r.id);
    daemon.windowPids.delete(r.id);
    daemon.windowClosed.delete(r.id);
    daemon.windowSeen.delete(r.id);
    daemon.hookAt.delete(r.id);
    daemon.turnStartedAt.delete(r.id);
    daemon.lastSent.delete(r.id);
    moveTask(daemon, r.id);
    daemon.modelLabels.delete(r.id);
    forgetNeeds(daemon, r.id);
    forgetWatcher(daemon, r.id);
    forgetTarget(daemon, r.id);
    if (into) emitSession(daemon, into.id, "updated");
  }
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

/** How many MCP processes are attached to the session. */
function pidsOf(daemon: Daemon, row: SessionRow): number {
  const set = daemon.attached.get(row.id);
  return set ? set.size : row.pid === undefined ? 0 : 1;
}

/**
 * A window left the folder's session. If another window of the folder holds a session of its own
 * without an MCP process, the folder's session folds into it and the MCP server goes with it, so
 * the folder keeps one session per window. True when it did.
 */
function handOver(daemon: Daemon, row: SessionRow): boolean {
  const heir = daemon.store
    .allSessions()
    .find(
      (r) =>
        r.id !== row.id &&
        r.status !== "offline" &&
        r.cli === row.cli &&
        samePath(r.cwd, row.cwd, daemon.platform) &&
        daemon.windowPids.has(r.id) &&
        pidsOf(daemon, r) === 0,
    );
  if (!heir) return false;
  merge(daemon, row, heir, undefined);
  return true;
}

/**
 * Notice a sleep or a clock step since the last sweep. Every session then gets a fresh window to
 * heartbeat, as after a daemon start.
 */
function noticeClockJump(daemon: Daemon, nowMs: number, sweepMs: number): void {
  const now = { wallMs: nowMs, monoMs: daemon.mono() };
  if (daemon.lastSweep && clockJumped(daemon.lastSweep, now, sweepMs)) daemon.resumedMs = nowMs;
  daemon.lastSweep = now;
}

export function sweep(daemon: Daemon, sweepMs = DEFAULT_SWEEP_MS): void {
  const nowMs = daemon.now().getTime();
  noticeClockJump(daemon, nowMs, sweepMs);
  pruneRetention(daemon);
  retryDaemonWakes(daemon, nowMs);
  replayTurnSpool(daemon);
  syncObserved(daemon);
  touchWindows(daemon);
  let online = 0;
  const rows = daemon.store.allSessions();
  // After a start, a sleep or a clock step, nobody is judged on time that may not have passed.
  const graceFrom =
    nowMs - daemon.resumedMs < OFFLINE_AFTER_MS + HEARTBEAT_INTERVAL_MS
      ? Math.max(daemon.startedMs, daemon.resumedMs)
      : daemon.startedMs;
  for (const row of rows) {
    if (row.status === "offline") continue;
    // A window's session of its own (a second window in a folder) has no MCP process to heartbeat:
    // it lives while its window does.
    const win = daemon.windowPids.get(row.id);
    if (win !== undefined && !daemon.isAlive(win)) {
      daemon.windowPids.delete(row.id);
      if (pidsOf(daemon, row) === 0) {
        depart(daemon, row.id, "offline");
        continue;
      }
      if (handOver(daemon, row)) continue;
      // The last window of the folder closed. The MCP server of OpenCode's shared background
      // service still runs and heartbeats, but nothing can show a turn: the session goes offline,
      // its mail waits, and the next window of the folder takes it back.
      daemon.windowClosed.add(row.id);
      depart(daemon, row.id, "offline");
      continue;
    }
    const ownsMcp = pidsOf(daemon, row) > 0;
    const lastSeenMs =
      win !== undefined && !ownsMcp ? nowMs : Math.max(Date.parse(row.lastSeenAt), graceFrom);
    const verdict = evaluateLiveness({ lastSeenMs, hostPid: row.hostPid }, nowMs, daemon.isAlive);
    if (!verdict.alive && verdict.reason === "host_dead") {
      depart(daemon, row.id, "offline");
      continue;
    }
    if (!verdict.alive) {
      // Missed heartbeats: away, which changes nothing. Away long enough: closed, still nothing
      // but the status (the lead role, mail, questions and requests stay).
      if (row.awaySince === undefined) {
        markAway(daemon, row);
      } else if (nowMs - Math.max(Date.parse(row.awaySince), graceFrom) >= AWAY_TO_OFFLINE_MS) {
        daemon.store.updateSession(row.id, { status: "offline", awaySince: null });
        daemon.offlineSince.set(row.id, nowMs);
        daemon.listeners.delete(row.id);
        emitSession(daemon, row.id, "offline");
        continue;
      }
    }
    online++;
    const pids = daemon.attached.get(row.id);
    if (pids) for (const q of [...pids]) if (!daemon.isAlive(q)) pids.delete(q);
    clearStuckBusy(daemon, row, nowMs);
  }
  void sweepWindows(daemon).catch((e) => daemon.log.error("window check failed", e));
  if (online > 0 || appOpen(daemon) || daemon.relay?.pairingActive()) {
    daemon.idleSince = nowMs;
  } else if (nowMs - daemon.idleSince >= daemon.idleExitMs) {
    daemon.requestIdleExit();
  }
}
