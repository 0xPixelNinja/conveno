import { existsSync } from "node:fs";
import {
  activeSpawnRecords,
  baseName,
  ConvenoError,
  cliDeliveryTier,
  detectRepo,
  generateSessionName,
  isOnline,
  type NamedSession,
  oneWindowPerHost,
  PENDING_GRACE_MS,
  type SpawnRecord,
  validateRename,
  WAKING_NOTICES,
} from "@conveno/core";
import {
  type CliKind,
  type IpcParams,
  newSessionId,
  RpcErrorCode,
  SESSION_ENDED_TEXT,
  type Session,
  SessionId,
  sanitizeLine,
} from "@conveno/protocol";
import { type SessionRow, type Store, toSession } from "../store.js";
import type { Daemon } from "./context.js";
import { forgetTarget, forgetWatcher, targetDone } from "./done.js";
import { emit, emitSession } from "./events.js";
import { recordFirstTask, stopOrphanedHelpers } from "./helpers.js";
import { forgetLoop } from "./loop.js";
import { forgetNeeds } from "./needs.js";
import { settleAsksOf } from "./permissions.js";
import { awaitsFirstMessage, daemonWake, stalledWoken, tierFor } from "./wake.js";

export function namedOf(rows: SessionRow[]): NamedSession[] {
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    ...(r.cli !== undefined ? { cli: r.cli } : {}),
    status: r.status,
    ...(r.awaySince !== undefined && r.status !== "offline" ? { awaySince: r.awaySince } : {}),
    ...(r.retiredAt !== undefined ? { retired: true } : {}),
    ...(r.deliveryTier === "acp" ? { helper: true } : {}),
  }));
}

/**
 * Every session's name for picking a new one. The name of a quit window whose conversation can be
 * resumed (a CLI with a window check, Codex, keeps it) stays taken while it is offline, so it
 * returns under its own name. A new window must not
 * take one of those, or mail sent to the old window by name would reach it.
 */
export function namesTaken(daemon: Daemon, rows: SessionRow[] = daemon.store.allSessions()) {
  const kept = (r: SessionRow): boolean =>
    r.status === "offline" &&
    !isRetired(r) &&
    r.deliveryTier !== "acp" &&
    r.nativeId !== undefined &&
    r.cli in daemon.windowChecks;
  return namedOf(rows).map((n, i) =>
    kept(rows[i] as SessionRow) ? { ...n, status: "idle" as const } : n,
  );
}

/** Ended for good: never adopted, revived or chosen as a recipient. */
export const isRetired = (r: SessionRow): boolean => r.retiredAt !== undefined;

/** Here right now: not away, not offline. */
const isHere = (r: SessionRow): boolean => r.status !== "offline" && r.awaySince === undefined;

/** How long an alias keeps an old id working after a merge or a replacement (as long as mail is kept). */
export const ALIAS_MS = 7 * 24 * 60 * 60_000;

/** The row an id names, following the aliases a merge or a replacement left. */
export function resolveId(daemon: Daemon, id: string): SessionRow | undefined {
  let cur = id;
  for (let i = 0; i < 8; i++) {
    const row = daemon.store.getSession(cur);
    if (row) return row;
    const next = daemon.store.aliasOf(cur);
    if (next === undefined) return undefined;
    cur = next;
  }
  return undefined;
}

export function requireSession(daemon: Daemon, id: string): SessionRow {
  const row = daemon.store.getSession(id);
  if (!row) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `No session with id ${id}. Register the session again.`,
      "session_gone",
    );
  }
  return row;
}

function windowClosedError(row: SessionRow): ConvenoError {
  return new ConvenoError(
    RpcErrorCode.NotFound,
    `Session "${row.name}" is offline: its window closed. Its mail is kept until it is resumed.`,
    "session_offline",
  );
}

function endedError(row: SessionRow): ConvenoError {
  return new ConvenoError(
    RpcErrorCode.NotFound,
    `Session "${row.name}" ${SESSION_ENDED_TEXT}.`,
    "session_ended",
  );
}

/**
 * The session a call acts as. A call is proof of life: an away session, or an offline one whose
 * host process still runs, is back at once instead of failing. Only an ended session, or an offline
 * one whose host is gone, is refused, each with its own reason.
 */
export function requireOnline(daemon: Daemon, id: string): SessionRow {
  const row = requireSession(daemon, id);
  if (isRetired(row) || daemon.ended.has(row.id)) throw endedError(row);
  if (daemon.windowClosed.has(row.id)) throw windowClosedError(row);
  if (isHere(row)) return row;
  return revive(daemon, row);
}

/** An away or offline session is back. Keeps its id, mail and helpers. */
function revive(daemon: Daemon, row: SessionRow): SessionRow {
  if (row.status === "offline" && row.hostPid !== undefined && !daemon.isAlive(row.hostPid)) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `Session "${row.name}" is offline: its window closed. Its mail is kept until it is resumed.`,
      "session_offline",
    );
  }
  const fields: Parameters<Store["updateSession"]>[1] = {
    awaySince: null,
    lastSeenAt: daemon.iso(),
  };
  if (row.status === "offline") {
    fields.status = "idle";
    fields.turnHops = 0;
    const named = namesTaken(daemon);
    if (named.some((s) => s.id !== row.id && isOnline(s) && s.name === row.name)) {
      fields.name = generateSessionName(row.cli, baseName(row.repoRoot ?? row.cwd), named);
    }
  }
  daemon.store.updateSession(row.id, fields);
  daemon.offlineSince.delete(row.id);
  emitSession(daemon, row.id, "updated");
  return requireSession(daemon, row.id);
}

/** The session missed its heartbeats. Nothing else changes: mail, questions and asks stay. */
export function markAway(daemon: Daemon, row: SessionRow): void {
  if (row.awaySince !== undefined || row.status === "offline") return;
  daemon.store.updateSession(row.id, { awaySince: daemon.iso() });
  emitSession(daemon, row.id, "updated");
}

/**
 * `unreadQuiet`: the unread messages that wake no one: sent with `wake: false`, or a daemon notice
 * that never starts a turn. Left out when there are none.
 */
function quietUnread(daemon: Daemon, id: SessionId): { unreadQuiet?: number } {
  const n = daemon.store
    .entries(id, { states: ["queued"] })
    .filter(
      (e) =>
        e.message.quiet === true ||
        (e.message.kind === "system" && !WAKING_NOTICES.has(e.message.body.event)),
    ).length;
  return n > 0 ? { unreadQuiet: n } : {};
}

/** Why an online session that cannot be woken now could not be (its wake's route went stale). */
function wakeIssueOf(daemon: Daemon, row: SessionRow, tier: string): { wakeIssue?: string } {
  if (tier === "live" || tier === "acp" || row.status === "offline") return {};
  const issue = daemon.wakeIssues.get(row.id);
  return issue ? { wakeIssue: issue.reason } : {};
}

/** The wire view of a session. Its `deliveryTier` is the live one (`tierFor`). */
export function view(daemon: Daemon, row: SessionRow): Session {
  const tier = tierFor(daemon, row);
  const starter = row.spawnedBy !== undefined ? resolveId(daemon, row.spawnedBy) : undefined;
  return {
    ...toSession(
      { ...row, deliveryTier: tier },
      daemon.store.unreadCount(row.id) + stalledWoken(daemon, row.id),
    ),
    ...(row.deliveryTier === "acp" ? { helper: true as const } : {}),
    ...(starter !== undefined ? { startedByName: starter.name } : {}),
    wakeable: tier === "live" || tier === "acp",
    ...wakeIssueOf(daemon, row, tier),
    ...(awaitsFirstMessage(daemon, row) ? { awaitsFirstMessage: true as const } : {}),
    ...quietUnread(daemon, row.id),
    ...(daemon.lastSent.has(row.id) ? { lastSentAt: daemon.lastSent.get(row.id) } : {}),
    ...(daemon.modelLabels.has(row.id) ? { model: daemon.modelLabels.get(row.id) } : {}),
    ...(daemon.needs.has(row.id) ? { needsYou: daemon.needs.get(row.id) } : {}),
    ...(daemon.wakeStopped.has(row.id) ? { wakeStopped: daemon.wakeStopped.get(row.id) } : {}),
  };
}

async function detect(p: IpcParams<"session.register">) {
  if (p.repo) return p.repo;
  const found = await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
  return found.root ? { root: found.root } : undefined;
}

/**
 * The session of a window an MCP process registered for after the window was seen: the one
 * session in the folder that has a window but no MCP process. With several, the process keeps a
 * session of its own and binds to a window by thread id when a tool call names it.
 */
function windowSessionForMcp(
  daemon: Daemon,
  p: IpcParams<"session.register">,
): SessionRow | undefined {
  if (p.acp || p.spawned || p.name !== undefined || p.pid === undefined) return undefined;
  if (daemon.windows.size === 0) return undefined;
  const rows = daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.status !== "offline" &&
        r.cli === p.cli &&
        r.pid === undefined &&
        r.nativeId !== undefined &&
        daemon.windows.get(r.nativeId)?.cli === p.cli &&
        samePath(r.cwd, p.cwd, daemon.platform),
    );
  return rows.length === 1 ? rows[0] : undefined;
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

/**
 * The row a registration takes over instead of making a new one, so the id, name, mail and
 * helpers survive an MCP reconnect, a resumed conversation or a reopened window. Same computer,
 * same CLI, not ended, and, in order:
 * 1. the CLI's conversation id (`resume.nativeId`) in the same folder, unless another live window
 *    holds that row;
 * 2. the id this process acted as (`resume.sessionId`, following aliases) with a dead or equal host
 *    and the same folder;
 * 3. the same host process (and folder, for OpenCode) for a CLI that has one window per process.
 * Several candidates: the newest.
 */
function adoptTarget(daemon: Daemon, p: IpcParams<"session.register">): SessionRow | undefined {
  const acp = p.acp === true;
  const rows = daemon.store
    .allSessions()
    .filter(
      (r) =>
        !isRetired(r) &&
        r.cli === p.cli &&
        r.deviceId === daemon.deviceId &&
        (r.deliveryTier === "acp") === acp,
    );
  const pick = (c: SessionRow[]) => c[c.length - 1];
  // The MCP process of agy's serve host is the host's own session, never one of its chats.
  const chatRow = (r: SessionRow): boolean =>
    (p.variant === "serve" || p.variant === "hub") && r.nativeId !== undefined;
  // A live window elsewhere has it: the same conversation open twice stays two sessions.
  const elsewhere = (r: SessionRow) =>
    isHere(r) && r.hostPid !== undefined && r.hostPid !== p.hostPid && daemon.isAlive(r.hostPid);
  const nativeId = p.resume?.nativeId;
  if (nativeId !== undefined) {
    const c = rows.filter(
      (r) => r.nativeId === nativeId && samePath(r.cwd, p.cwd, daemon.platform) && !elsewhere(r),
    );
    if (c.length > 0) return pick(c);
  }
  const before =
    p.resume?.sessionId === undefined ? undefined : resolveId(daemon, p.resume.sessionId);
  // A window whose CLI said it ended comes back only as the same conversation (rule 1).
  if (
    before &&
    !daemon.ended.has(before.id) &&
    // Codex's windows share one host, so its hint cannot tell them apart: a window whose window
    // was seen closed is not taken back by whatever MCP process registers next in its folder (a
    // new window). It returns with its own conversation,.
    !(before.cli === "codex" && daemon.windowClosed.has(before.id)) &&
    rows.some((r) => r.id === before.id) &&
    !chatRow(before) &&
    samePath(before.cwd, p.cwd, daemon.platform) &&
    (before.hostPid === undefined ||
      before.hostPid === p.hostPid ||
      !daemon.isAlive(before.hostPid))
  ) {
    return before;
  }
  if (acp || p.hostPid === undefined) return undefined;
  if (!oneWindowPerHost(p.cli)) return restartedHost(daemon, rows, p);
  const same = rows.filter(
    (r) =>
      !daemon.ended.has(r.id) &&
      !chatRow(r) &&
      r.hostPid === p.hostPid &&
      (p.cli !== "opencode" || samePath(r.cwd, p.cwd, daemon.platform)),
  );
  const here = same.filter(isHere);
  if (here.length > 0) return pick(here);
  // A session that is away or closed is taken back only in its own folder.
  const back = same.filter((r) => samePath(r.cwd, p.cwd, daemon.platform));
  return back.length > 0 ? pick(back) : undefined;
}

/** A host that went away this recently (a restart) leaves a window that may come back under a new host. */
const RESTART_WINDOW_MS = 5 * 60_000;

/**
 * The CLI's shared background server (Codex's app-server) restarted, for a CLI whose one host
 * serves several windows: the window's MCP server registers again under a new host, with no
 * conversation id yet. When exactly one session of the folder holds a conversation and its host is
 * gone (and it did not end or close), it is that window: the registration takes it over, so its
 * id and mail stay.
 */
function restartedHost(
  daemon: Daemon,
  rows: SessionRow[],
  p: IpcParams<"session.register">,
): SessionRow | undefined {
  const nowMs = daemon.now().getTime();
  const lost = rows.filter(
    (r) =>
      r.nativeId !== undefined &&
      r.hostPid !== undefined &&
      r.hostPid !== p.hostPid &&
      !daemon.isAlive(r.hostPid) &&
      !daemon.ended.has(r.id) &&
      !daemon.windowClosed.has(r.id) &&
      samePath(r.cwd, p.cwd, daemon.platform) &&
      nowMs - (daemon.offlineSince.get(r.id) ?? Date.parse(r.lastSeenAt)) < RESTART_WINDOW_MS,
  );
  // Another window of the folder may also have lost its host: not told apart until a hook names
  // the conversation (`session.bind`).
  return lost.length === 1 ? lost[0] : undefined;
}

/** Take over `row` for this registration (see `adoptTarget`). */
function adopt(daemon: Daemon, row: SessionRow, p: IpcParams<"session.register">) {
  const fields: Parameters<Store["updateSession"]>[1] = {
    lastSeenAt: daemon.iso(),
    awaySince: null,
  };
  if (row.status === "offline") {
    fields.status = "idle";
    fields.turnHops = 0;
    const named = namesTaken(daemon);
    if (named.some((s) => s.id !== row.id && isOnline(s) && s.name === row.name)) {
      fields.name = generateSessionName(row.cli, baseName(row.repoRoot ?? row.cwd), named);
    }
  }
  if (p.hostPid !== undefined && p.hostPid !== row.hostPid) {
    fields.hostPid = p.hostPid;
    fields.hostPids = p.hostPids ?? null;
    // The old host's processes are gone with it.
    daemon.attached.delete(row.id);
  }
  const live = [...(daemon.attached.get(row.id) ?? [])].filter((q) => daemon.isAlive(q));
  if (p.pid !== undefined && live.length === 0) fields.pid = p.pid;
  if (p.resume?.nativeId !== undefined && row.nativeId === undefined) {
    fields.nativeId = p.resume.nativeId;
  }
  if (p.cliVersion !== undefined) fields.cliVersion = p.cliVersion;
  daemon.store.updateSession(row.id, fields);
  daemon.offlineSince.delete(row.id);
  daemon.ended.delete(row.id);
  daemon.windowClosed.delete(row.id);
  const now = requireSession(daemon, row.id);
  if (p.pid !== undefined) attachedOf(daemon, now).add(p.pid);
  if (p.model !== undefined) setModelLabel(daemon, row.id, p.model);
  emitSession(daemon, row.id, "updated");
  // Mail kept while it was away can go now.
  daemonWake(daemon, row.id);
  return { session: view(daemon, requireSession(daemon, row.id)) };
}

export function register(
  daemon: Daemon,
  p: IpcParams<"session.register">,
  repo?: { root: string; remoteUrlHash?: string },
  /** `fresh`: always a new row, never one taken over (a chat of agy's serve host). */
  opts: { fresh?: boolean } = {},
) {
  const found = opts.fresh ? undefined : adoptTarget(daemon, p);
  if (found) return adopt(daemon, found, p);
  const known = opts.fresh ? undefined : windowSessionForMcp(daemon, p);
  if (known && p.pid !== undefined) {
    attachedOf(daemon, known).add(p.pid);
    daemon.store.updateSession(known.id, { pid: p.pid, lastSeenAt: daemon.iso() });
    return { session: view(daemon, daemon.store.getSession(known.id) ?? known) };
  }
  const id = newSessionId();
  const at = daemon.iso();
  const row = daemon.store.tx(() => {
    // A quit window that can come back keeps its name.
    const named = namesTaken(daemon);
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
    const parent = p.startedBy ? resolveId(daemon, p.startedBy) : undefined;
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
    if (p.startedBy !== undefined) r.spawnedBy = parent?.id ?? p.startedBy;
    // The CLI said which conversation this is: the row holds it unless a live window does.
    const conv = p.resume?.nativeId;
    if (
      conv !== undefined &&
      !daemon.store.allSessions().some((o) => o.nativeId === conv && isHere(o))
    ) {
      r.nativeId = conv;
    }
    daemon.store.insertSession(r);
    return r;
  });
  if (p.spawned) daemon.usageStats.spawned++;
  daemon.usageStats.clis.add(p.cli);
  attachedOf(daemon, row);
  if (p.firstTask !== undefined && p.firstTask.trim() !== "")
    recordFirstTask(daemon, row, p.firstTask);
  if (p.model !== undefined) setModelLabel(daemon, row.id, p.model);
  emitSession(daemon, row.id, "registered");
  return { session: view(daemon, daemon.store.getSession(row.id) ?? row) };
}

/**
 * The spawn record of a window that `conveno spawn --window` or `spawn_session` opened in this
 * folder and that has no session yet. Its CLI's MCP server and hooks run under the shared server,
 * not under the window, so they cannot find the record by their ancestors; the folder and the
 * time of the spawn can. With several, the oldest.
 */
export function spawnedWindow(daemon: Daemon, cli: CliKind, cwd: string): SpawnRecord | undefined {
  const dir = daemon.hostAt?.dataDir;
  if (dir === undefined) return undefined;
  const nowMs = daemon.now().getTime();
  const named = new Set(
    daemon.store
      .allSessions()
      .filter((r) => r.status !== "offline")
      .map((r) => r.name),
  );
  return activeSpawnRecords(dir, daemon.isAlive, nowMs)
    .filter(
      (r) =>
        r.cli === cli &&
        !r.acp &&
        r.cwd !== undefined &&
        samePath(r.cwd, cwd, daemon.platform) &&
        nowMs - Date.parse(r.startedAt) < PENDING_GRACE_MS &&
        !named.has(r.name),
    )
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))[0];
}

/**
 * The session a spawn asked for, for a new window in `cwd` that is that spawn's (`spawnedWindow`).
 * Undefined when no spawn waits for a window there. Used by the observer and by a hook, whichever
 * sees the window first.
 */
export function registerSpawnedWindow(
  daemon: Daemon,
  cli: CliKind,
  cwd: string,
  repo: { root: string } | undefined,
) {
  const rec = spawnedWindow(daemon, cli, cwd);
  if (!rec) return undefined;
  const base = { cli, cwd, spawned: false, acp: false };
  const startedBy = SessionId.safeParse(rec.spawnedBy);
  try {
    return register(
      daemon,
      {
        ...base,
        name: rec.name,
        spawned: true,
        ...(startedBy.success ? { startedBy: startedBy.data } : {}),
        ...(rec.task !== undefined ? { firstTask: rec.task } : {}),
      },
      repo,
    );
  } catch (e) {
    if (e instanceof ConvenoError && e.code === RpcErrorCode.Conflict) {
      return register(daemon, base, repo);
    }
    throw e;
  }
}

/**
 * A second window in a folder gets a session of its own: a copy of the folder's session, without
 * an MCP process (the folder's MCP server stays attached to the first one). It lives as long as
 * its window (`session.window`).
 */
export function addWindowRow(daemon: Daemon, from: SessionRow): SessionRow {
  const id = newSessionId();
  const at = daemon.iso();
  const row = daemon.store.tx(() => {
    const named = namesTaken(daemon);
    const r: SessionRow = {
      id,
      name: generateSessionName(from.cli, baseName(from.repoRoot ?? from.cwd), named),
      cli: from.cli,
      deviceId: daemon.deviceId,
      cwd: from.cwd,
      status: "idle",
      deliveryTier: from.deliveryTier,
      spawned: false,
      spawnDepth: 0,
      autoRuns: [],
      turnHops: 0,
      startedAt: at,
      lastSeenAt: at,
    };
    if (from.cliVersion !== undefined) r.cliVersion = from.cliVersion;
    if (from.variant !== undefined) r.variant = from.variant;
    if (from.repoRoot !== undefined) r.repoRoot = from.repoRoot;
    if (from.repoRemoteUrlHash !== undefined) r.repoRemoteUrlHash = from.repoRemoteUrlHash;
    if (from.hostPid !== undefined) r.hostPid = from.hostPid;
    if (from.hostPids !== undefined) r.hostPids = from.hostPids;
    daemon.store.insertSession(r);
    return r;
  });
  emitSession(daemon, row.id, "registered");
  return daemon.store.getSession(row.id) ?? row;
}

export async function registerAsync(daemon: Daemon, p: IpcParams<"session.register">) {
  return register(daemon, p, await detect(p));
}

export function heartbeat(daemon: Daemon, sessionId: SessionId, pid?: number) {
  const row = requireSession(daemon, sessionId);
  if (isRetired(row) || daemon.ended.has(row.id)) throw endedError(row);
  // The process of a shared server outlives the window: its beat is not the window's.
  if (daemon.windowClosed.has(row.id)) throw windowClosedError(row);
  const at = daemon.iso();
  if (isHere(row)) {
    if (pid !== undefined) attachedOf(daemon, row).add(pid);
    daemon.store.updateSession(sessionId, { lastSeenAt: at });
    return { lastSeenAt: at };
  }
  // An away or offline session that heartbeats again is back, with its id and mail. A name
  // another session took meanwhile is replaced by a fresh one.
  const back = revive(daemon, row);
  if (pid !== undefined) attachedOf(daemon, back).add(pid);
  daemonWake(daemon, sessionId);
  return { lastSeenAt: back.lastSeenAt };
}

/** The model label a session reports, as one line of plain text (it is shown in a terminal). */
export function setModelLabel(daemon: Daemon, sessionId: SessionId, model: string): void {
  const clean = sanitizeLine(model);
  if (clean === "") daemon.modelLabels.delete(sessionId);
  else daemon.modelLabels.set(sessionId, clean);
}

/**
 * The session went offline for real: its host process died, its last process left with no host to
 * wait for, or it ended (`retire`). Its waiting permission requests end, its questions to the person
 * go, and sessions waiting for it to finish are told. Its mail is kept (see the retention in
 * liveness.ts). Idle helpers it started stop.
 */
export function depart(
  daemon: Daemon,
  sessionId: SessionId,
  change: "unregistered" | "offline",
  opts: { retire?: boolean } = {},
): void {
  const row = requireSession(daemon, sessionId);
  daemon.store.updateSession(sessionId, {
    status: "offline",
    awaySince: null,
    ...(opts.retire ? { retiredAt: daemon.iso() } : {}),
  });
  daemon.listeners.delete(sessionId);
  daemon.woken.delete(sessionId);
  daemon.attached.delete(sessionId);
  daemon.windowPids.delete(sessionId);
  daemon.hookAt.delete(sessionId);
  settleAsksOf(daemon, sessionId);
  forgetNeeds(daemon, sessionId, { keepForms: !opts.retire });
  forgetLoop(daemon, sessionId);
  if (row.status !== "offline") targetDone(daemon, row, "offline");
  if (opts.retire) forgetWatcher(daemon, sessionId);
  daemon.offlineSince.set(sessionId, daemon.now().getTime());
  daemon.finishedSent.delete(sessionId);
  emitSession(daemon, sessionId, change);
  stopOrphanedHelpers(daemon);
}

/**
 * Every window of `row`'s CLI in its folder is closed, though the CLI's server (and the MCP
 * servers it runs) lives on: the sessions go offline and stay so until a window resumes them. Mail
 * waits; nothing runs a turn with no window to show it.
 */
/**
 * A window check found no window of `row`'s CLI in its folder. The folder's sessions go offline
 * only when every one of them is idle and had its window seen by a check before: a turn in
 * progress is never cut off (it ends on its own), and a session whose window no check ever saw (a
 * window the check does not recognise) is not taken for closed. True when they went offline.
 */
export function windowGone(daemon: Daemon, row: SessionRow): boolean {
  const online = daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.status !== "offline" &&
        r.cli === row.cli &&
        r.deliveryTier !== "acp" &&
        samePath(r.cwd, row.cwd, daemon.platform),
    );
  if (online.length === 0) return false;
  if (!online.every((r) => r.status === "idle" && daemon.windowSeen.has(r.id))) return false;
  closeWindows(daemon, online[0] as SessionRow);
  return true;
}

export function closeWindows(daemon: Daemon, row: SessionRow): void {
  const folder = daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.status !== "offline" &&
        r.cli === row.cli &&
        r.deliveryTier !== "acp" &&
        samePath(r.cwd, row.cwd, daemon.platform),
    );
  for (const r of folder) {
    daemon.windowClosed.add(r.id);
    if (r.nativeId !== undefined) daemon.closedThreads.add(r.nativeId);
    depart(daemon, r.id, "offline");
  }
}

/**
 * With `pid`, that MCP process detaches and the session stays online while another is attached;
 * the session departs with its last one. Without `pid` it departs at once.
 */
export function unregister(daemon: Daemon, sessionId: SessionId, pid?: number) {
  const row = requireSession(daemon, sessionId);
  if (isRetired(row) || daemon.ended.has(row.id)) return { ok: true as const };
  if (pid !== undefined) {
    if (row.status === "offline") return { ok: true as const };
    const set = attachedOf(daemon, row);
    set.delete(pid);
    if (set.size > 0) {
      if (row.pid === pid) daemon.store.updateSession(sessionId, { pid: [...set][0] as number });
      return { ok: true as const };
    }
    // OpenCode's MCP server runs in a background service that outlives its windows, and it leaves
    // when it finds no window in the folder: the window closed, the session is offline and stays
    // so against the service's wake listener, until a window opens (see `windowClosed`).
    if (row.cli === "opencode" && row.deliveryTier !== "acp") {
      daemon.windowClosed.add(sessionId);
      depart(daemon, sessionId, "offline");
      return { ok: true as const };
    }
    // The last process left while the CLI still runs (an MCP reconnect, a window probe that missed):
    // away, so a new process of the same window takes the session back as it was.
    if (row.hostPid !== undefined && daemon.isAlive(row.hostPid)) {
      daemon.attached.delete(sessionId);
      markAway(daemon, row);
      return { ok: true as const };
    }
    depart(daemon, sessionId, "unregistered");
    return { ok: true as const };
  }
  // Without a pid the session ended. A background helper (its ACP host exited) ends for good: it
  // can never come back. A window (a Codex SessionEnd) is closed, refusing its leftover processes,
  // but its conversation may be resumed: it keeps its mail until then, as any closed window does.
  if (row.deliveryTier === "acp") {
    depart(daemon, sessionId, "unregistered", { retire: true });
    return { ok: true as const };
  }
  daemon.ended.add(sessionId);
  if (row.status !== "offline") depart(daemon, sessionId, "unregistered");
  return { ok: true as const };
}

/**
 * Delete a session and its mail (the app's "Remove this session"). Idle helpers it started stop.
 * A window that is still open registers again on its next heartbeat or tool call.
 */
export function remove(daemon: Daemon, sessionId: SessionId) {
  const row = requireSession(daemon, sessionId);
  const shown = { ...view(daemon, row), status: "offline" as const };
  // A window that is still open registers again: it keeps this name, which may be one the person chose.
  if (row.status !== "offline" && !isRetired(row) && !daemon.ended.has(row.id)) {
    const pids = new Set(attachedOf(daemon, row));
    daemon.removedNames.set(sessionId, {
      cli: row.cli,
      cwd: row.cwd,
      pids,
      name: row.name,
      until: daemon.now().getTime() + REMOVED_NAME_MS,
    });
  }
  daemon.store.deleteSession(sessionId);
  daemon.listeners.delete(sessionId);
  daemon.woken.delete(sessionId);
  daemon.wokenAt.delete(sessionId);
  daemon.interrupted.delete(sessionId);
  daemon.wakersOff.delete(sessionId);
  daemon.wakeIssues.delete(sessionId);
  daemon.offlineSince.delete(sessionId);
  daemon.finishedSent.delete(sessionId);
  daemon.stoppingHelpers.delete(sessionId);
  daemon.attached.delete(sessionId);
  daemon.windowPids.delete(sessionId);
  daemon.windowClosed.delete(sessionId);
  daemon.hookAt.delete(sessionId);
  daemon.lastSent.delete(sessionId);
  daemon.modelLabels.delete(sessionId);
  forgetNeeds(daemon, sessionId);
  settleAsksOf(daemon, sessionId);
  forgetWatcher(daemon, sessionId);
  forgetTarget(daemon, sessionId);
  emit(daemon, { event: "session.updated", data: { session: shown, change: "unregistered" } });
  daemon.relay?.sessionsChanged();
  stopOrphanedHelpers(daemon);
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
  const row = requireOnline(daemon, p.sessionId);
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

/**
 * The folder's shared MCP session is not a window: with observer windows open in its folder
 * the windows have their own rows, so it stays out of the list. So does the MCP session of agy's
 * serve host or app hub (`variant: "serve"` or `"hub"`, no conversation). The row itself is untouched.
 */
export function isSharedMcpRow(daemon: Daemon, r: SessionRow): boolean {
  if (r.status === "offline" || r.deliveryTier === "acp" || r.nativeId !== undefined) return false;
  // agy's serve host: its MCP session stands for no chat, each chat has a session of its own.
  if (r.variant === "serve" || r.variant === "hub") return true;
  for (const w of daemon.windows.values()) {
    if (w.cli === r.cli && samePath(w.cwd, r.cwd, daemon.platform)) return true;
  }
  return false;
}

export function list(daemon: Daemon, p: IpcParams<"session.list">) {
  const rows = daemon.store.allSessions().filter((r) => {
    if (r.status === "offline" && !p.includeOffline) return false;
    if (p.cli && r.cli !== p.cli) return false;
    if (p.repo && r.repoRoot !== p.repo && baseName(r.repoRoot ?? r.cwd) !== p.repo) return false;
    return !isSharedMcpRow(daemon, r);
  });
  const remote = daemon.relay?.remoteSessions({ cli: p.cli, repo: p.repo }) ?? [];
  return { sessions: [...rows.map((r) => view(daemon, r)), ...remote] };
}

/** Do two directory paths name the same place, ignoring trailing separators (and case on Windows)? */
export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  // Windows and macOS folders do not tell case apart (macOS by default), as in core's `same`.
  const norm = (p: string): string => {
    const s = p.replace(/[\\/]+$/, "");
    if (platform === "win32") return s.replace(/\\/g, "/").toLowerCase();
    return platform === "darwin" ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
