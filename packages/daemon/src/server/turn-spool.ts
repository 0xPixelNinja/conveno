import { dropTurnEnd, pendingTurnEnds } from "@conveno/core";
import type { Daemon } from "./context.js";
import { turnEnd } from "./turns.js";

/**
 * Takes the turn ends a hook kept on disk because the daemon did not answer in time (frozen,
 * restarting, busy). Each one goes to the session that holds the conversation, as the hook would
 * have sent it, so the result is posted and the session goes idle. A turn end is dropped, not
 * replayed, when a newer turn started or a wake is in flight: it would end the wrong turn. The
 * result is keyed on the CLI's turn id, so an end the daemon already took posts nothing twice.
 * Runs at every sweep. Never throws.
 */
export function replayTurnSpool(daemon: Daemon): void {
  const dir = daemon.hostAt?.dataDir;
  if (dir === undefined) return;
  const nowMs = daemon.now().getTime();
  for (const { file, entry } of pendingTurnEnds(dir, nowMs)) {
    const row = daemon.store
      .allSessions()
      .filter((r) => r.cli === entry.cli && r.nativeId === entry.nativeId)
      .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0];
    // Not registered (yet): keep it until the session is back, or it ages out.
    if (!row || row.status === "offline") continue;
    const newer = (daemon.turnStartedAt.get(row.id) ?? 0) > entry.at;
    if (newer || daemon.woken.has(row.id)) {
      dropTurnEnd(file);
      continue;
    }
    try {
      turnEnd(daemon, {
        sessionId: row.id as never,
        allowContinue: false,
        ...(entry.interrupted ? { interrupted: true } : {}),
        outcome: entry.outcome,
        ...(entry.finalText === undefined ? {} : { finalText: entry.finalText }),
        ...(entry.nativeTurnId === undefined ? {} : { nativeTurnId: entry.nativeTurnId }),
      });
      dropTurnEnd(file);
    } catch {
      // The session went away between the lookup and the call: try again next sweep.
    }
  }
}
