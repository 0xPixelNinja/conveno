import {
  appendHookLog,
  claimOrchestrator,
  clearOrchestrator,
  effectiveHolder,
  leadLogLine,
  readSettings,
} from "@conveno/core";
import { type Message, newMessageId, type SessionId } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import { type Conn, DAEMON_SENDER_ID, type Daemon } from "./context.js";
import { emit, emitMessage, emitSession } from "./events.js";
import { requireCli } from "./ipc.js";
import { namedOf, requireSession } from "./sessions.js";

/** The orchestrator as routing sees it: the holder, if it is online. */
export function orchestratorNow(daemon: Daemon): SessionId | null {
  return effectiveHolder(daemon.store.holder(), namedOf(daemon.store.allSessions()))?.id ?? null;
}

/**
 * The saved preferred lead CLI takes the lead when it registers and nobody online leads. The
 * settings are read on each register, so a change needs no restart. It is the normal claim.
 */
export function claimPreferredLead(daemon: Daemon, row: SessionRow): void {
  if (daemon.settingsPath === undefined) return;
  const settings = readSettings(daemon.settingsPath);
  if (settings.leadCli !== row.cli) return;
  // A lead must be one of the tools the user chose.
  if (settings.tools && !settings.tools.includes(row.cli)) return;
  if (orchestratorNow(daemon) !== null) return;
  claim(daemon, row.id, "preferred");
}

export function leadName(daemon: Daemon, id: SessionId | null): string | null {
  return id ? (daemon.store.getSession(id)?.name ?? null) : null;
}

/** One line in `<dataDir>/logs/lead.log` when the holder changed. Never throws. */
export function logLead(
  daemon: Daemon,
  previous: string | null,
  before: SessionId | null,
  after: SessionId | null,
  via: string,
): void {
  if (before === after || !daemon.leadLog) return;
  try {
    appendHookLog(
      daemon.leadLog,
      leadLogLine({ at: daemon.now(), lead: leadName(daemon, after), previous, via }),
    );
  } catch {
    // Ignored.
  }
}

export function claim(daemon: Daemon, sessionId: SessionId, via: string) {
  requireSession(daemon, sessionId);
  const rows = daemon.store.allSessions();
  const holder = daemon.store.holder();
  const res = claimOrchestrator(holder, sessionId, namedOf(rows));
  const prevName = leadName(daemon, holder);
  const at = daemon.iso();
  const sent: Message[] = [];
  daemon.store.tx(() => {
    daemon.store.setHolder(res.orchestrator);
    for (const n of res.notices) {
      const m: Message = {
        id: newMessageId(),
        from: DAEMON_SENDER_ID,
        to: n.to,
        kind: "system",
        body: { event: n.event, detail: n.detail },
        urgent: false,
        createdAt: at,
      };
      daemon.store.insertMessage(m, n.to, at);
      sent.push(m);
    }
  });
  logLead(daemon, prevName, holder, res.orchestrator, via);
  if (res.notices.length > 0) {
    emit(daemon, {
      event: "orchestrator.changed",
      data: { orchestrator: res.orchestrator, previous: res.previous },
    });
    emitSession(daemon, sessionId, "updated");
    if (res.previous) emitSession(daemon, res.previous, "updated");
    for (const m of sent) emitMessage(daemon, m, m.to as SessionId);
  }
  return { orchestrator: res.orchestrator, previous: res.previous };
}

export function clearLead(daemon: Daemon, conn: Conn) {
  requireCli(conn, "clear the lead");
  const holder = daemon.store.holder();
  const res = clearOrchestrator(holder, namedOf(daemon.store.allSessions()));
  const prevName = leadName(daemon, holder);
  const at = daemon.iso();
  const sent: Message[] = [];
  daemon.store.tx(() => {
    daemon.store.setHolder(null);
    for (const n of res.notices) {
      const m: Message = {
        id: newMessageId(),
        from: DAEMON_SENDER_ID,
        to: n.to,
        kind: "system",
        body: { event: n.event, detail: n.detail },
        urgent: false,
        createdAt: at,
      };
      daemon.store.insertMessage(m, n.to, at);
      sent.push(m);
    }
  });
  logLead(daemon, prevName, holder, null, "clear");
  if (holder !== null) {
    emit(daemon, { event: "orchestrator.changed", data: { orchestrator: null, previous: holder } });
    if (res.previous) emitSession(daemon, res.previous, "updated");
    for (const m of sent) emitMessage(daemon, m, m.to as SessionId);
  }
  return { previous: res.previous };
}
