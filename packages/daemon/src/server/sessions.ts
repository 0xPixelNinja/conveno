import { existsSync } from "node:fs";
import {
  baseName,
  ConvenoError,
  cliDeliveryTier,
  detectRepo,
  effectiveHolder,
  generateSessionName,
  holderAfterDeparture,
  isOnline,
  type NamedSession,
  oneWindowPerHost,
  validateRename,
} from "@conveno/core";
import {
  type IpcParams,
  newSessionId,
  RpcErrorCode,
  SESSION_ENDED_TEXT,
  type Session,
  type SessionId,
  sanitizeLine,
} from "@conveno/protocol";
import { type SessionRow, toSession } from "../store.js";
import type { Daemon } from "./context.js";
import { forgetWatcher, targetDone } from "./done.js";
import { emit, emitSession } from "./events.js";
import { claimPreferredLead, leadName, logLead } from "./lead.js";
import { forgetLoop } from "./loop.js";
import { forgetNeeds } from "./needs.js";
import { settleAsksOf } from "./permissions.js";
import { stalledWoken, tierFor } from "./wake.js";

export function namedOf(rows: SessionRow[]): NamedSession[] {
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status }));
}

export function requireSession(daemon: Daemon, id: string): SessionRow {
  const row = daemon.store.getSession(id);
  if (!row) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `No session with id ${id}. Register the session again.`,
    );
  }
  return row;
}

export function requireOnline(daemon: Daemon, id: string): SessionRow {
  const row = requireSession(daemon, id);
  if (row.status === "offline") {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Session "${row.name}" is offline. Register the session again.`,
    );
  }
  return row;
}

/** `unreadQuiet`: the unread messages sent with `wake: false`. Left out when there are none. */
function quietUnread(daemon: Daemon, id: SessionId): { unreadQuiet?: number } {
  const n = daemon.store
    .entries(id, { states: ["queued"] })
    .filter((e) => e.message.quiet === true).length;
  return n > 0 ? { unreadQuiet: n } : {};
}

/** The wire view of a session. Its `deliveryTier` is the live one (`tierFor`). */
export function view(daemon: Daemon, row: SessionRow): Session {
  const holder = effectiveHolder(daemon.store.holder(), namedOf([row]));
  const tier = tierFor(daemon, row);
  return {
    ...toSession(
      { ...row, deliveryTier: tier },
      holder?.id === row.id,
      daemon.store.unreadCount(row.id) + stalledWoken(daemon, row.id),
    ),
    wakeable: tier === "live" || tier === "acp",
    ...quietUnread(daemon, row.id),
    ...(daemon.lastSent.has(row.id) ? { lastSentAt: daemon.lastSent.get(row.id) } : {}),
    ...(daemon.modelLabels.has(row.id) ? { model: daemon.modelLabels.get(row.id) } : {}),
    ...(daemon.needs.has(row.id) ? { needsYou: daemon.needs.get(row.id) } : {}),
    ...(daemon.wakeStopped.has(row.id) ? { wakeStopped: daemon.wakeStopped.get(row.id) } : {}),
  };
}

export async function detect(p: IpcParams<"session.register">) {
  if (p.repo) return p.repo;
  const found = await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
  return found.root ? { root: found.root } : undefined;
}

/**
 * The session an MCP server of a one-window-per-host CLI attaches to: the online, non-ACP
 * session of the same CLI under the same host process (and in the same folder, for OpenCode,
 * whose server hosts every folder).
 */
export function attachTarget(
  daemon: Daemon,
  p: IpcParams<"session.register">,
): SessionRow | undefined {
  if (p.acp || p.hostPid === undefined || !oneWindowPerHost(p.cli)) return undefined;
  return daemon.store
    .allSessions()
    .find(
      (r) =>
        r.status !== "offline" &&
        r.cli === p.cli &&
        r.deliveryTier !== "acp" &&
        r.hostPid === p.hostPid &&
        (p.cli !== "opencode" || samePath(r.cwd, p.cwd, daemon.platform)),
    );
}

/** The MCP pids attached to a session; seeded with the pid it registered with. */
export function attachedOf(daemon: Daemon, row: SessionRow): Set<number> {
  let set = daemon.attached.get(row.id);
  if (!set) {
    set = new Set(row.pid === undefined ? [] : [row.pid]);
    daemon.attached.set(row.id, set);
  }
  return set;
}

export function touchHook(daemon: Daemon, id: string): void {
  daemon.hookAt.set(id, daemon.now().getTime());
}

/** How long a removed session's name is kept for its window to come back under it. */
const REMOVED_NAME_MS = 10 * 60_000;

/** The name a removed session had, when this registration is its window coming back. */
function nameBeforeRemoval(
  daemon: Daemon,
  p: IpcParams<"session.register">,
): { key: string; name: string } | undefined {
  const now = daemon.now().getTime();
  for (const [key, r] of daemon.removedNames) {
    if (r.until <= now) {
      daemon.removedNames.delete(key);
      continue;
    }
    const same =
      r.cli === p.cli &&
      samePath(r.cwd, p.cwd, daemon.platform) &&
      p.pid !== undefined &&
      r.pids.has(p.pid);
    if (same) return { key, name: r.name };
  }
  return undefined;
}

export function register(
  daemon: Daemon,
  p: IpcParams<"session.register">,
  repo?: { root: string; remoteUrlHash?: string },
) {
  const window = attachTarget(daemon, p);
  if (window) {
    if (p.pid !== undefined) attachedOf(daemon, window).add(p.pid);
    daemon.store.updateSession(window.id, { lastSeenAt: daemon.iso() });
    return { session: view(daemon, daemon.store.getSession(window.id) ?? window) };
  }
  const id = newSessionId();
  const at = daemon.iso();
  const row = daemon.store.tx(() => {
    const named = namedOf(daemon.store.allSessions());
    const base = baseName(repo?.root ?? p.cwd);
    const before = p.name === undefined ? nameBeforeRemoval(daemon, p) : undefined;
    let name: string | undefined;
    if (before) {
      daemon.removedNames.delete(before.key);
      try {
        name = validateRename(id, before.name, named);
      } catch {
        // Taken meanwhile: the usual naming below.
      }
    }
    name ??=
      p.name !== undefined
        ? validateRename(id, p.name, named)
        : generateSessionName(p.cli, base, named);
    const parent = p.spawnedBy ? daemon.store.getSession(p.spawnedBy) : undefined;
    const r: SessionRow = {
      id,
      name,
      cli: p.cli,
      deviceId: daemon.deviceId,
      cwd: p.cwd,
      status: "idle",
      deliveryTier: p.acp ? "acp" : cliDeliveryTier(p.cli),
      spawned: p.spawned,
      spawnDepth: parent ? parent.spawnDepth + 1 : 0,
      autoRuns: [],
      turnHops: 0,
      startedAt: at,
      lastSeenAt: at,
    };
    if (p.cliVersion !== undefined) r.cliVersion = p.cliVersion;
    if (p.variant !== undefined) r.variant = p.variant;
    if (repo) {
      r.repoRoot = repo.root;
      if (repo.remoteUrlHash !== undefined) r.repoRemoteUrlHash = repo.remoteUrlHash;
    }
    if (p.pid !== undefined) r.pid = p.pid;
    if (p.hostPid !== undefined) r.hostPid = p.hostPid;
    if (p.hostPids !== undefined) r.hostPids = p.hostPids;
    if (p.spawnedBy !== undefined) r.spawnedBy = p.spawnedBy;
    daemon.store.insertSession(r);
    return r;
  });
  attachedOf(daemon, row);
  if (p.model !== undefined) setModelLabel(daemon, row.id, p.model);
  emitSession(daemon, row.id, "registered");
  claimPreferredLead(daemon, row);
  return { session: view(daemon, daemon.store.getSession(row.id) ?? row) };
}

export async function registerAsync(daemon: Daemon, p: IpcParams<"session.register">) {
  return register(daemon, p, await detect(p));
}

export function heartbeat(daemon: Daemon, sessionId: SessionId, pid?: number) {
  const row = requireSession(daemon, sessionId);
  if (daemon.retired.has(sessionId)) {
    throw new ConvenoError(RpcErrorCode.NotFound, `Session "${row.name}" ${SESSION_ENDED_TEXT}.`);
  }
  const at = daemon.iso();
  if (row.status !== "offline") {
    if (pid !== undefined) attachedOf(daemon, row).add(pid);
    daemon.store.updateSession(sessionId, { lastSeenAt: at });
    return { lastSeenAt: at };
  }
  // An offline session that heartbeats again comes back, unless its host died or its name was taken.
  const named = namedOf(daemon.store.allSessions());
  const taken = named.some((s) => s.id !== sessionId && isOnline(s) && s.name === row.name);
  if ((row.hostPid !== undefined && !daemon.isAlive(row.hostPid)) || taken) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Session "${row.name}" is offline and cannot come back. Register the session again.`,
    );
  }
  daemon.store.updateSession(sessionId, { status: "idle", lastSeenAt: at });
  if (pid !== undefined) attachedOf(daemon, row).add(pid);
  daemon.offlineSince.delete(sessionId);
  emitSession(daemon, sessionId, "updated");
  return { lastSeenAt: at };
}

/** The model label a session reports, as one line of plain text (it is shown in a terminal). */
export function setModelLabel(daemon: Daemon, sessionId: SessionId, model: string): void {
  const clean = sanitizeLine(model);
  if (clean === "") daemon.modelLabels.delete(sessionId);
  else daemon.modelLabels.set(sessionId, clean);
}

export function depart(
  daemon: Daemon,
  sessionId: SessionId,
  change: "unregistered" | "offline",
): void {
  const before = daemon.store.holder();
  const after = holderAfterDeparture(before, sessionId);
  const prevName = leadName(daemon, before);
  daemon.store.tx(() => {
    daemon.store.updateSession(sessionId, { status: "offline" });
    if (after !== before) daemon.store.setHolder(after);
  });
  logLead(daemon, prevName, before, after, "departed");
  daemon.listeners.delete(sessionId);
  daemon.woken.delete(sessionId);
  daemon.attached.delete(sessionId);
  daemon.hookAt.delete(sessionId);
  settleAsksOf(daemon, sessionId);
  forgetNeeds(daemon, sessionId);
  forgetLoop(daemon, sessionId);
  targetDone(daemon, requireSession(daemon, sessionId), "offline");
  forgetWatcher(daemon, sessionId);
  daemon.offlineSince.set(sessionId, daemon.now().getTime());
  emitSession(daemon, sessionId, change);
  if (after !== before) {
    emit(daemon, {
      event: "orchestrator.changed",
      data: { orchestrator: after, previous: before },
    });
  }
}

/**
 * With `pid`, that MCP process detaches and the session stays online while another is attached;
 * the session departs with its last one. Without `pid` it departs at once.
 */
export function unregister(daemon: Daemon, sessionId: SessionId, pid?: number) {
  const row = requireSession(daemon, sessionId);
  if (row.status === "offline") return { ok: true as const };
  if (pid !== undefined) {
    const set = attachedOf(daemon, row);
    set.delete(pid);
    if (set.size > 0) {
      if (row.pid === pid) daemon.store.updateSession(sessionId, { pid: [...set][0] as number });
      return { ok: true as const };
    }
  }
  if (pid === undefined) daemon.retired.add(sessionId);
  depart(daemon, sessionId, "unregistered");
  return { ok: true as const };
}

/**
 * Delete a session and its mail (the app's "Remove this session"). The lead role goes with it.
 * A window that is still open registers again on its next heartbeat or tool call.
 */
export function remove(daemon: Daemon, sessionId: SessionId) {
  const row = requireSession(daemon, sessionId);
  const shown = { ...view(daemon, row), status: "offline" as const };
  // A window that is still open registers again: it keeps this name, which may be one the person chose.
  if (row.status !== "offline" && !daemon.retired.has(sessionId)) {
    const pids = new Set(attachedOf(daemon, row));
    daemon.removedNames.set(sessionId, {
      cli: row.cli,
      cwd: row.cwd,
      pids,
      name: row.name,
      until: daemon.now().getTime() + REMOVED_NAME_MS,
    });
  }
  const before = daemon.store.holder();
  const after = holderAfterDeparture(before, sessionId);
  const prevName = leadName(daemon, before);
  daemon.store.tx(() => {
    if (after !== before) daemon.store.setHolder(after);
    daemon.store.deleteSession(sessionId);
  });
  logLead(daemon, prevName, before, after, "removed");
  daemon.listeners.delete(sessionId);
  daemon.woken.delete(sessionId);
  daemon.wokenAt.delete(sessionId);
  daemon.interrupted.delete(sessionId);
  daemon.wakersOff.delete(sessionId);
  daemon.offlineSince.delete(sessionId);
  daemon.attached.delete(sessionId);
  daemon.hookAt.delete(sessionId);
  daemon.lastSent.delete(sessionId);
  daemon.modelLabels.delete(sessionId);
  forgetNeeds(daemon, sessionId);
  settleAsksOf(daemon, sessionId);
  emit(daemon, { event: "session.updated", data: { session: shown, change: "unregistered" } });
  daemon.relay?.sessionsChanged();
  if (after !== before) {
    emit(daemon, {
      event: "orchestrator.changed",
      data: { orchestrator: after, previous: before },
    });
  }
  return { ok: true as const };
}

export function rename(daemon: Daemon, p: IpcParams<"session.rename">) {
  const row = requireSession(daemon, p.sessionId);
  const name = validateRename(p.sessionId, p.name, namedOf(daemon.store.allSessions()));
  if (name !== row.name) {
    daemon.store.updateSession(p.sessionId, { name });
    emitSession(daemon, p.sessionId, "updated");
  }
  return { session: view(daemon, requireSession(daemon, p.sessionId)) };
}

export function setStatus(daemon: Daemon, p: IpcParams<"session.setStatus">) {
  const row = requireSession(daemon, p.sessionId);
  if (row.status === "offline") {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Session "${row.name}" is offline. Register the session again.`,
    );
  }
  if (p.status === "offline") {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      'Status "offline" is set by the daemon. Use idle, busy or waiting_on_question, or unregister the session.',
    );
  }
  const fields: { status?: typeof row.status; statusText?: string | null } = {};
  if (p.status !== undefined) fields.status = p.status;
  if (p.statusText !== undefined) {
    // One line of plain text: control characters and newlines would break the listing.
    const clean = p.statusText === null ? "" : sanitizeLine(p.statusText);
    fields.statusText = clean === "" ? null : clean;
  }
  daemon.store.updateSession(p.sessionId, fields);
  emitSession(daemon, p.sessionId, "updated");
  return { session: view(daemon, requireSession(daemon, p.sessionId)) };
}

export function list(daemon: Daemon, p: IpcParams<"session.list">) {
  const rows = daemon.store.allSessions().filter((r) => {
    if (r.status === "offline" && !p.includeOffline) return false;
    if (p.cli && r.cli !== p.cli) return false;
    if (p.repo && r.repoRoot !== p.repo && baseName(r.repoRoot ?? r.cwd) !== p.repo) return false;
    return true;
  });
  const remote = daemon.relay?.remoteSessions({ cli: p.cli, repo: p.repo }) ?? [];
  return { sessions: [...rows.map((r) => view(daemon, r)), ...remote] };
}

/** Do two directory paths name the same place, ignoring trailing separators (and case on Windows)? */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, "");
    return platform === "win32" ? s.replace(/\\/g, "/").toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
