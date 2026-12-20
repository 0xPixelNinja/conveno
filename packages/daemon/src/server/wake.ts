import { randomBytes } from "node:crypto";
import {
  autoCandidates,
  CLI_DESCRIPTORS,
  type DaemonWake,
  formatContinuation,
  requeueEntries,
  type WakeOutcome,
} from "@conveno/core";
import type { DeliveryTier, IpcParams, Message, SessionId } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { recordDelivery } from "./delivery.js";
import { emitSession } from "./events.js";
import { forgetWake, rememberWake } from "./observe.js";
import { closeWindows, requireSession, view, windowGone } from "./sessions.js";
import { continueWith } from "./turns.js";

/** Message bytes one daemon wake hands over: the text goes on a command line (\`codex queue\`). */
const DAEMON_WAKE_BYTES = 16_000;
/** First wait before a daemon wake is tried again; doubles up to the max. */
const WAKE_RETRY_MS = 15_000;
/** A wake still not a turn after this long counts as unread in status (see `stalledWoken`). */
const WOKEN_STALL_MS = 30_000;
const WAKE_RETRY_MAX_MS = 5 * 60_000;

/**
 * \`acp\` for an ACP host. \`live\` while something can wake the session: a listener's connection
 * is open, or the session is busy in a turn a listener's CLI ends with its own hook (it continues
 * with what waits, then arms a new listener), or a daemon waker can reach it. Otherwise the CLI's
 * own tier.
 */
export function tierFor(daemon: Daemon, row: SessionRow): DeliveryTier {
  if (row.deliveryTier === "acp") return "acp";
  if (listenerConnected(daemon, row.id)) return "live";
  if (row.status === "busy" && daemon.listeners.has(row.id)) return "live";
  if (daemonWakerFor(daemon, row) && !daemon.wakersOff.has(row.id)) return "live";
  return row.deliveryTier;
}

/**
 * How long a new Codex window may go without its conversation before Conveno takes it for one that
 * keeps its own server: the shared server's window is normally found within a second or two.
 */
const CODEX_OWN_SERVER_AFTER_MS = 10_000;

/**
 * A window nothing can wake before the person types in it: an Antigravity window that has not had
 * its first turn (its hooks have not bound a conversation yet, no `nativeId`), a Grok window on
 * Windows with neither a listener (`conveno grok-wake`) nor a watcher yet (a message waits until
 * the agent starts the watcher after its first answer), or a Codex window that keeps its own server (`codex --profile`, `--no-daemon`, ...):
 * the shared server never shows its conversation, so it has none until its first prompt. True only
 * while the window is not wakeable some other way.
 */
export function awaitsFirstMessage(daemon: Daemon, row: SessionRow): boolean {
  if (row.status === "offline") return false;
  if (row.cli === "antigravity")
    return row.nativeId === undefined && tierFor(daemon, row) === "next_turn";
  if (row.cli === "codex") {
    return (
      row.nativeId === undefined &&
      row.status === "idle" &&
      !row.spawned &&
      daemon.now().getTime() - Date.parse(row.startedAt) >= CODEX_OWN_SERVER_AFTER_MS &&
      tierFor(daemon, row) === "next_turn"
    );
  }
  return (
    row.cli === "grok" &&
    row.status !== "busy" &&
    daemon.platform === "win32" &&
    tierFor(daemon, row) === "inbox"
  );
}

export function listenerConnected(daemon: Daemon, id: string): boolean {
  const conn = daemon.listeners.get(id)?.conn;
  return conn !== undefined && daemon.conns.has(conn) && !conn.socket.destroyed;
}

/** A connection closed: a listener that asked on it no longer makes its session wakeable. */
export function listenerGone(daemon: Daemon, conn: Conn): void {
  if (daemon.stopping) return;
  for (const [id, rec] of daemon.listeners) {
    if (rec.conn !== conn) continue;
    rec.conn = undefined;
    emitSession(daemon, id, "updated");
  }
}

/** The waker that may be asked for `row`. One on trial after a cooldown is asked but not "live". */
function daemonWakerFor(daemon: Daemon, row: SessionRow): DaemonWake | undefined {
  if (row.nativeId === undefined || daemon.wakersOff.get(row.id)?.retrying === false) {
    return undefined;
  }
  return daemon.wakers[row.cli];
}

/**
 * A message landed for \`id\`. When its CLI has a daemon waker, no listener is connected and the
 * session is idle, hand the waiting messages to the waker (under the wake limit, like
 * \`turn.wake\`, and under \`DAEMON_WAKE_BYTES\`, since they go on a command line). \`queued\`
 * and \`unknown\` keep them delivered (a wake that timed out may have landed: a requeue could
 * deliver them twice). \`failed\` and \`unsupported\` put them back; after \`failed\` or the wake
 * limit, the sweep tries again with a growing delay. One wake per session at a time.
 */
export function daemonWake(daemon: Daemon, id: SessionId): void {
  if (daemon.daemonWaking.has(id)) return;
  const row = daemon.store.getSession(id);
  const check = row && row.deliveryTier !== "acp" ? daemon.windowChecks[row.cli] : undefined;
  if (!row || !check || row.status !== "idle" || !daemonWakerFor(daemon, row)) {
    startDaemonWake(daemon, id);
    return;
  }
  // The CLI's server keeps a conversation loaded after its window quit: look for the window
  // before anything is handed over, so a message for a quit window stays stored and is never
  // reported delivered.
  daemon.daemonWaking.add(id);
  void check(row.cwd)
    .catch(() => undefined)
    .then((open) => {
      daemon.daemonWaking.delete(id);
      if (daemon.stopping) return;
      if (open) daemon.windowSeen.add(id);
      if (open === false) {
        // No window: nothing is handed over, so no turn runs that nobody sees. The folder's
        // sessions go offline only when their windows were seen and none is in a turn; else the
        // check runs again later.
        daemon.wakeRetry.delete(id);
        const cur = daemon.store.getSession(id);
        if (cur && !windowGone(daemon, cur) && cur.status !== "offline")
          scheduleWakeRetry(daemon, id);
        return;
      }
      startDaemonWake(daemon, id);
    });
}

function startDaemonWake(daemon: Daemon, id: SessionId): void {
  if (daemon.daemonWaking.has(id)) return;
  const row = daemon.store.getSession(id);
  const wake =
    row?.status === "idle" && !listenerConnected(daemon, id) && daemonWakerFor(daemon, row);
  if (!row || !wake) {
    daemon.wakeRetry.delete(id);
    return;
  }
  const d = continueWith(daemon, row, true, false, DAEMON_WAKE_BYTES);
  if (d.messages.length === 0) {
    // Over the wake limit: try again once the window slides. Nothing that may wake: stop.
    const queued = daemon.store.entries(id, { states: ["queued"] });
    if (autoCandidates(queued, id).length > 0) scheduleWakeRetry(daemon, id);
    else daemon.wakeRetry.delete(id);
    return;
  }
  markWoken(daemon, id, d.messages);
  daemon.daemonWaking.add(id);
  const wakeId = randomBytes(12).toString("base64url");
  const text = formatContinuation(d.messages, d.remaining);
  const session = view(daemon, requireSession(daemon, id));
  const ids = d.messages.map((m) => m.id);
  // An observer of the CLI's server may see the turn start with this wake, even before `wake`
  // returns.
  rememberWake(daemon, wakeId, id, ids);
  void (async () => {
    let outcome: WakeOutcome;
    try {
      outcome = await wake({
        session,
        text,
        messages: d.messages,
        ...(row.nativeId !== undefined ? { nativeId: row.nativeId } : {}),
        wakeId,
        ...(daemon.interrupted.has(id) ? { interrupted: true } : {}),
      });
    } catch (e) {
      daemon.log.error(`${row.cli} waker failed`, e);
      outcome = "failed";
    }
    daemon.daemonWaking.delete(id);
    if (outcome === "queued" || outcome === "unknown" || daemon.stopping) {
      daemon.wakeRetry.delete(id);
      // Only a wake the tool took proves the waker: a timeout leaves a session on trial there.
      if (outcome === "queued" && daemon.wakersOff.delete(id)) daemon.relay?.sessionsChanged();
      if (!daemon.stopping) {
        // `queued`: the tool holds them until its turn starts. `unknown`: never handed over again.
        // Either is ignored for messages the observer already confirmed delivered.
        const name = CLI_DESCRIPTORS.find((c) => c.id === row.cli)?.name ?? row.cli;
        if (outcome === "queued") recordDelivery(daemon, id, ids, "held", `${name} has it queued`);
        else recordDelivery(daemon, id, ids, "unknown", `${name} did not answer in time`);
      }
      return;
    }
    forgetWake(daemon, wakeId);
    if (outcome === "closed") {
      // Nobody has the window open: the messages wait for it. With a window check the session
      // goes offline only when that is safe (see `windowGone`), else the wake is tried again later;
      // without one the waker's word is all there is.
      daemon.wakeRetry.delete(id);
      requeueFor(daemon, id, ids);
      const cur = daemon.store.getSession(id);
      if (!daemon.windowChecks[row.cli]) closeWindows(daemon, row);
      else if (cur && !windowGone(daemon, cur) && cur.status !== "offline")
        scheduleWakeRetry(daemon, id);
      return;
    }
    if (outcome === "unsupported") {
      daemon.wakeRetry.delete(id);
      const version = daemon.store.getSession(id)?.cliVersion;
      daemon.wakersOff.set(row.id, {
        atMs: daemon.now().getTime(),
        retrying: false,
        ...(version !== undefined ? { version } : {}),
      });
      daemon.log.note(
        `the ${row.cli} waker cannot wake ${row.name}: off for ${WAKERS_OFF_MS / 60_000} min or until ${row.cli} changes`,
      );
      daemon.relay?.sessionsChanged();
    }
    if (daemon.store.getSession(id)?.status === "offline") {
      daemon.wakeRetry.delete(id);
      return;
    }
    requeueFor(daemon, id, ids);
    if (outcome === "failed") scheduleWakeRetry(daemon, id);
  })();
}

/**
 * How long a session's daemon waker stays off after \`unsupported\`. An update of the CLI (a new
 * version at its next registration) turns it back on sooner.
 */
export const WAKERS_OFF_MS = 10 * 60_000;

/**
 * Ask daemon wakers again after their cooldown, and turn them fully back on when the CLI's version
 * changed. After a cooldown the session stays `next_turn` until a wake goes through, so one that
 * can never wake (no waker binary, a shim) does not flap between live and not. Sweep.
 */
export function wakersBackOn(daemon: Daemon, nowMs: number): void {
  for (const [id, off] of [...daemon.wakersOff]) {
    const row = daemon.store.getSession(id);
    if (!row) {
      daemon.wakersOff.delete(id);
      continue;
    }
    const updated = row.cliVersion !== off.version;
    if (!updated && (off.retrying !== false || nowMs - off.atMs < WAKERS_OFF_MS)) continue;
    if (updated) daemon.wakersOff.delete(id);
    else daemon.wakersOff.set(id, { ...off, retrying: true });
    daemon.log.note(
      `the ${row.cli} waker is on again for ${row.name} (${updated ? `${row.cli} changed` : "cooldown over"})`,
    );
    daemon.relay?.sessionsChanged();
    if (row.status === "idle") daemonWake(daemon, id as SessionId);
  }
}

/** Try a daemon wake of \`id\` again later, each time waiting twice as long, up to a cap. */
function scheduleWakeRetry(daemon: Daemon, id: SessionId): void {
  const delayMs = Math.min(
    (daemon.wakeRetry.get(id)?.delayMs ?? 0) * 2 || WAKE_RETRY_MS,
    WAKE_RETRY_MAX_MS,
  );
  daemon.wakeRetry.set(id, { atMs: daemon.now().getTime() + delayMs, delayMs });
}

/** Run the daemon wakes whose retry is due. Called by the sweep. */
export function retryDaemonWakes(daemon: Daemon, nowMs: number): void {
  for (const [id, r] of [...daemon.wakeRetry]) {
    if (r.atMs <= nowMs) daemonWake(daemon, id as SessionId);
  }
}

/**
 * The person interrupted the session's turn. Codex keeps queued input while a turn is interrupted
 * (\`ext/queue/src/service.rs\`, \`wake_if_loaded\` skips \`AgentStatus::Interrupted\`), so what the
 * last wake handed over counts as unread now instead of after \`WOKEN_STALL_MS\`, and no daemon
 * wake is tried until a turn starts again. Its messages then wait for the person's next prompt.
 */
export function markInterrupted(daemon: Daemon, id: string): void {
  const was = daemon.interrupted.has(id);
  daemon.interrupted.add(id);
  daemon.wakeRetry.delete(id);
  if (daemon.woken.has(id)) daemon.wokenAt.set(id, daemon.now().getTime() - WOKEN_STALL_MS);
  if (!was) daemon.relay?.sessionsChanged();
}

/** A turn started or ended normally: the session can be woken again. */
export function clearInterrupted(daemon: Daemon, id: string): void {
  if (daemon.interrupted.delete(id)) daemon.relay?.sessionsChanged();
}

export function markWoken(daemon: Daemon, id: string, messages: readonly Message[]): void {
  daemon.woken.set(id, new Set(messages.map((m) => m.id)));
  daemon.wokenAt.set(id, daemon.now().getTime());
}

/**
 * Messages a wake handed over that no turn took up: the CLI accepted them but the turn never
 * started (Codex keeps queued input while a turn is interrupted). Counted as unread so status
 * shows them. A turn start or end clears \`woken\`.
 */
export function stalledWoken(daemon: Daemon, id: string): number {
  const at = daemon.wokenAt.get(id);
  if (at === undefined || daemon.now().getTime() - at < WOKEN_STALL_MS) return 0;
  return daemon.woken.get(id)?.size ?? 0;
}

/**
 * Delivered messages go back to queued. When they are from the last wake and that wake made the
 * session busy, the wake never became a turn: the session is idle again and the wake does not
 * count against the limit.
 */
export function requeue(daemon: Daemon, p: IpcParams<"message.requeue">) {
  requireSession(daemon, p.sessionId);
  return requeueFor(daemon, p.sessionId, p.ids);
}

export function requeueFor(daemon: Daemon, id: SessionId, ids: readonly Message["id"][]) {
  const woken = daemon.woken.get(id);
  const fromWake = woken !== undefined && ids.some((m) => woken.has(m));
  const res = daemon.store.tx(() => {
    const r = requeueEntries(daemon.store.entries(id, { ids: [...ids] }), ids);
    for (const e of r.changed) daemon.store.saveEntry(id, e);
    const row = requireSession(daemon, id);
    const idle = fromWake && r.changed.length > 0 && row.status === "busy";
    if (idle) {
      daemon.store.updateSession(id, {
        status: "idle",
        turnHops: 0,
        autoRuns: row.autoRuns.slice(0, -1),
      });
    }
    return { requeued: r.changed.length, idle };
  });
  if (fromWake) daemon.woken.delete(id);
  if (res.idle) emitSession(daemon, id, "updated");
  return { requeued: res.requeued };
}
