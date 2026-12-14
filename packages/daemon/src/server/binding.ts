import { existsSync } from "node:fs";
import {
  baseName,
  detectRepo,
  generateSessionName,
  oneWindowPerHost,
  readAncestry,
} from "@conveno/core";
import type { IpcParams, Session } from "@conveno/protocol";
import type { SessionRow, Store } from "../store.js";
import type { Daemon } from "./context.js";
import { refuseOldMail } from "./delivery.js";
import { setWatch } from "./done.js";
import { emitSession } from "./events.js";
import { moveNeeds } from "./needs.js";
import {
  ALIAS_MS,
  addWindowRow,
  attachedOf,
  isRetired,
  namesTaken,
  registerSpawnedWindow,
  requireOnline,
  requireSession,
  samePath,
  touchHook,
  view,
} from "./sessions.js";
import { daemonWake } from "./wake.js";

/** Time the daemon spends reading the process table for one `session.hostOf`. */
const HOST_OF_TIMEOUT_MS = 1_500;

/**
 * Find the session a hook belongs to: the one online session whose `hostPid` equals `pid`.
 * Exact equality only, with no walk to farther ancestors, so a hook from a CLI that has no
 * session matches nothing. Two sessions under one CLI process are ambiguous, so the result is
 * null; the daemon never guesses. With `cwd`, the sessions that share the pid are narrowed to
 * those registered in the same folder (separators, trailing slash, case
 * on Windows), so several folders on one OpenCode 2.x server stay apart. Two sessions in one
 * folder still match nothing.
 */
export function byHost(daemon: Daemon, p: IpcParams<"session.byHost">) {
  const { pid, cwd, nativeId } = p;
  // With `includeOffline`, a session in its removal grace still counts, after the online ones.
  const rows = daemon.store.allSessions().filter((r) => p.includeOffline || r.status !== "offline");
  const live = (list: SessionRow[]): SessionRow[] => {
    const online = list.filter((r) => r.status !== "offline");
    return online.length > 0 ? online : list;
  };
  if (nativeId !== undefined) {
    // The CLI named its own session: a miss means no session of this CLI owns that id yet, and a
    // guess by pid and folder could hand its messages to another session of the same host.
    const own = live(rows.filter((r) => r.nativeId === nativeId))[0];
    if (!own) return { session: null };
    // The same CLI session resumed in a second terminal: the id names the other terminal's
    // session, and the hook's process holds a session of its own, which takes its messages.
    // A process that holds none (an extension that only knows the id) gets the holder.
    const pids = [...(own.hostPid === undefined ? [] : [own.hostPid]), ...(own.hostPids ?? [])];
    if (pids.length === 0 || pids.includes(pid)) return { session: view(daemon, own) };
    const mine = pidHolders(daemon, rows, pid, cwd, live);
    return { session: view(daemon, mine.length === 1 ? (mine[0] as SessionRow) : own) };
  }
  const holders = pidHolders(daemon, rows, pid, cwd, live);
  const only = holders.length === 1 ? holders[0] : undefined;
  if (only) touchHook(daemon, only.id);
  return { session: only ? view(daemon, only) : null };
}

/** Sessions whose host is `pid` (in `cwd`, when given), online ones first. */
function pidHolders(
  daemon: Daemon,
  rows: SessionRow[],
  pid: number,
  cwd: string | undefined,
  live: (list: SessionRow[]) => SessionRow[],
): SessionRow[] {
  return live(
    rows.filter(
      (r) => r.hostPid === pid && (cwd === undefined || samePath(r.cwd, cwd, daemon.platform)),
    ),
  );
}

/**
 * Walk up from a hook's parent pid to its host CLI, for a hook that would otherwise read the
 * process table itself. With no online session of the hook's CLI there is nothing the hook could
 * deliver to, so it answers `online: false` without reading anything. The answer is only the
 * pid: the hook still goes through `byHost`, which decides whether a session owns it.
 * `complete: false` means the table could not be read here and the hook should read it itself.
 */
export async function hostOf(daemon: Daemon, p: IpcParams<"session.hostOf">) {
  // A closed session counts too: its conversation may be resumed in a window with no session yet.
  const any = daemon.store.allSessions().some((r) => r.cli === p.cli && !isRetired(r));
  if (!any) return { online: false, complete: true };
  const a = await readAncestry({
    ppid: p.ppid,
    timeoutMs: HOST_OF_TIMEOUT_MS,
    launcherPaths: p.launcherPaths ?? [],
    io: daemon.processIo,
  });
  return {
    online: true,
    complete: a.complete,
    ...(a.complete && a.hostPid !== undefined ? { hostPid: a.hostPid } : {}),
  };
}

/**
 * A hook records the CLI's own id for its session. One online session holds an id at a time,
 * so a CLI that reuses an id for a new session (a resumed thread) moves it there.
 */
export function setNative(daemon: Daemon, p: IpcParams<"session.setNative">) {
  const row = requireOnline(daemon, p.sessionId);
  daemon.closedThreads.delete(p.nativeId);
  if (row.nativeId === p.nativeId) return { session: view(daemon, row) };
  const all = daemon.store.allSessions().filter((r) => r.id !== row.id && !isRetired(r));
  // A closed window resumed: the conversation's old session survives, with its id and mail.
  const closed = row.deliveryTier === "acp" ? undefined : closedOwnerOf(daemon, row, p.nativeId);
  if (closed) return { session: merge(daemon, row, closed, row.pid) };
  const others = all.filter((r) => r.nativeId === p.nativeId && r.status !== "offline");
  daemon.store.tx(() => {
    for (const o of others) daemon.store.updateSession(o.id, { nativeId: null });
    daemon.store.updateSession(row.id, { nativeId: p.nativeId });
  });
  for (const o of others) emitSession(daemon, o.id, "updated");
  emitSession(daemon, row.id, "updated");
  // Messages that waited while the daemon could not reach the session can go now.
  daemonWake(daemon, row.id);
  return { session: view(daemon, requireSession(daemon, row.id)) };
}

/**
 * A desktop app session learns its workspace from a hook: the app starts Conveno in its install
 * folder, so the row moves to the folder the user has open. A name made from the old folder
 * follows it; a name the user chose stays. Only an app session moves (`variant` on the call may
 * mark one); a CLI row keeps the folder it registered with.
 */
export async function setCwd(daemon: Daemon, p: IpcParams<"session.setCwd">) {
  const row = requireOnline(daemon, p.sessionId);
  // A chat of the app's hub got its folder at bind: nothing to follow.
  if (row.variant === "hub") return { session: view(daemon, row) };
  const app = row.variant === "app" || p.variant === "app";
  if (!app) return { session: view(daemon, row) };
  return { session: await moveToFolder(daemon, row, p.cwd, "app") };
}

/**
 * Move a session to `cwd`: its repo and, when the name is the automatic one, its name follow.
 * `variant` is set on the row when it has none yet (an app session learns it from its hook).
 */
export async function moveToFolder(
  daemon: Daemon,
  row: SessionRow,
  cwd: string,
  variant?: "app",
): Promise<Session> {
  const p = { cwd };
  const found = samePath(row.cwd, p.cwd, daemon.platform)
    ? undefined
    : await detectRepo(p.cwd, { exists: (path) => existsSync(path) });
  // The row may have changed while the repo was looked up.
  const cur = requireOnline(daemon, row.id);
  const fields: Parameters<Store["updateSession"]>[1] = {};
  if (variant !== undefined && cur.variant !== variant) fields.variant = variant;
  if (found && !samePath(cur.cwd, p.cwd, daemon.platform)) {
    const oldBase = baseName(cur.repoRoot ?? cur.cwd);
    const prefix = generateSessionName(cur.cli, oldBase, []).replace(/1$/, "");
    const auto = cur.name.startsWith(prefix) && /^\d+$/.test(cur.name.slice(prefix.length));
    fields.cwd = p.cwd;
    fields.repoRoot = found.root ?? null;
    if (auto) {
      const others = namesTaken(
        daemon,
        daemon.store.allSessions().filter((r) => r.id !== cur.id),
      );
      fields.name = generateSessionName(cur.cli, baseName(found.root ?? p.cwd), others);
    }
  }
  if (Object.keys(fields).length > 0) {
    daemon.store.updateSession(cur.id, fields);
    emitSession(daemon, cur.id, "updated");
  }
  return view(daemon, requireSession(daemon, cur.id));
}

/**
 * The session of the window a hook runs in, among the online sessions of its CLI: the one under
 * its host process (and in its folder, when the hook says which). Codex shares one host process
 * between windows, so there it prefers a session that has no conversation yet, and takes a bound
 * one only when it is the only one. Null when it is ambiguous or none matches.
 */
function windowRow(
  daemon: Daemon,
  rows: SessionRow[],
  p: IpcParams<"session.bind">,
): SessionRow | undefined {
  if (p.hostPid === undefined) return undefined;
  const { cwd } = p;
  const cands = rows.filter(
    (r) => r.hostPid === p.hostPid && (cwd === undefined || samePath(r.cwd, cwd, daemon.platform)),
  );
  // OpenCode tells its windows of one folder apart (`session.window`), so a folder can hold
  // several sessions: a conversation with no holder goes to the one that has none yet.
  if (oneWindowPerHost(p.cli) && p.cli !== "opencode") {
    return cands.length === 1 ? cands[0] : undefined;
  }
  const unbound = cands.filter((r) => r.nativeId === undefined);
  if (unbound.length > 0) return unbound.length === 1 ? unbound[0] : undefined;
  return cands.length === 1 ? cands[0] : undefined;
}

/**
 * `session.bind` from a hook that has only its parent pid. Answers without the hook walking the
 * process tree when the conversation settles it: exactly one online session of the CLI holds the
 * id, and the hook's parent is that session's host, or the hook starts no turn (a Stop or an
 * idle never moves a window), or that session is already busy. A conversation no window could
 * take (no session online, or a hook that is no turn start and every session has a
 * conversation) answers none. Anything else needs the host pid: `needsHost`. So only the turn
 * start of an idle conversation walks.
 */
function bindWithoutHost(daemon: Daemon, rows: SessionRow[], p: IpcParams<"session.bind">) {
  // A turn start of a conversation only a closed session holds: it may be resuming here, which
  // needs the host pid (see `resumeByHook`).
  if (
    p.turnStart &&
    !rows.some((r) => r.nativeId === p.nativeId) &&
    daemon.store
      .allSessions()
      .some(
        (r) =>
          r.cli === p.cli && r.status === "offline" && !isRetired(r) && r.nativeId === p.nativeId,
      )
  ) {
    return { session: null, needsHost: true };
  }
  if (rows.length === 0) return { session: null };
  const holders = rows.filter((r) => r.nativeId === p.nativeId);
  const [holder] = holders;
  if (p.holderOnly && holders.length === 0) return { session: null };
  if (holders.length === 1 && holder) {
    const pids = [
      ...(holder.hostPid === undefined ? [] : [holder.hostPid]),
      ...(holder.hostPids ?? []),
    ];
    const own = p.ppid !== undefined && pids.includes(p.ppid);
    if (own || !p.turnStart || holder.status === "busy" || p.holderOnly) {
      touchHook(daemon, holder.id);
      return { session: view(daemon, holder) };
    }
  } else if (holders.length === 0 && !p.turnStart && rows.every((r) => r.nativeId !== undefined)) {
    return { session: null };
  }
  return { session: null, needsHost: true };
}

/**
 * Bind a conversation to the window's session (see `session.bind` in the protocol). The session
 * that holds the id wins; a caller with a session of its own is merged into it. Otherwise only a
 * turn start moves the window to the conversation, and a conversation that is not the window's
 * current one is ignored by every other hook. Replaces `setNative` for hooks and MCP servers.
 */
export function bind(daemon: Daemon, p: IpcParams<"session.bind">) {
  const caller = p.sessionId === undefined ? undefined : requireOnline(daemon, p.sessionId);
  if (caller && caller.cli !== p.cli) return { session: null };
  const rows = daemon.store.allSessions().filter((r) => r.status !== "offline" && r.cli === p.cli);
  if (!caller && p.hostPid === undefined) return bindWithoutHost(daemon, rows, p);
  let holder = rows.find((r) => r.nativeId === p.nativeId);
  // `holderOnly`: the holder answers, whatever process the hook runs under (agy's shared server
  // runs the hooks of every window attached to it).
  if (holder && !caller && p.hostPid !== undefined && !p.holderOnly) {
    // The same conversation resumed in a second terminal: the id names the other terminal's
    // session, and this hook's process holds a session of its own, which the id moves to.
    const pids = [
      ...(holder.hostPid === undefined ? [] : [holder.hostPid]),
      ...(holder.hostPids ?? []),
    ];
    if (pids.length > 0 && !pids.includes(p.hostPid)) {
      const mine = rows.filter((r) => r.hostPid === p.hostPid);
      const first = mine[0];
      if (mine.length === 1 && first && first.id !== holder.id) {
        // The conversation's host is gone (the CLI's shared server restarted) and this host's
        // session has no conversation yet: the same window under a new host, not a second terminal.
        if (first.nativeId === undefined && pids.every((q) => !daemon.isAlive(q))) {
          return { session: merge(daemon, first, holder, first.pid) };
        }
        holder = undefined;
      }
    }
  }
  if (holder) {
    if (caller && caller.id !== holder.id) {
      // One Codex MCP process serves every window in a folder and acts as each in turn: the
      // session it acted as before is another window's, and stays.
      if (!oneWindowPerHost(p.cli) && caller.nativeId !== undefined) {
        return { session: view(daemon, holder) };
      }
      return { session: merge(daemon, caller, holder, p.pid) };
    }
    if (!caller) touchHook(daemon, holder.id);
    return { session: view(daemon, adoptDeadHost(daemon, holder, p)) };
  }
  if (p.holderOnly) return { session: null };
  const row = caller ?? windowRow(daemon, rows, p);
  if (!row) return resumeByHook(daemon, p);
  // A new window's first hook found the folder's MCP session: a spawn may be waiting for it.
  if (
    !caller &&
    p.turnStart &&
    !oneWindowPerHost(p.cli) &&
    row.nativeId === undefined &&
    row.deliveryTier !== "acp"
  ) {
    const repo = row.repoRoot === undefined ? undefined : { root: row.repoRoot };
    const spawned = registerSpawnedWindow(daemon, p.cli, row.cwd, repo);
    if (spawned) {
      const own = requireSession(daemon, spawned.session.id);
      touchHook(daemon, own.id);
      return { session: takeNative(daemon, rows, own, p.nativeId) };
    }
  }
  // A closed window resumed (`claude --resume`, `codex resume`, a reopened conversation): this
  // window's new session is merged into the conversation's old one, which keeps its id and mail.
  // From a hook only at a turn start, like any move of a window.
  const closed = row.deliveryTier === "acp" ? undefined : closedOwnerOf(daemon, row, p.nativeId);
  // A hook that is no turn start also names it when the window's session has no conversation yet
  // (the CLI's shared server restarted and the window's MCP server registered again): that session
  // is the old one's window, whatever the hook is.
  if (closed && (caller || p.turnStart || row.nativeId === undefined)) {
    return { session: merge(daemon, row, closed, p.pid) };
  }
  if (!caller) touchHook(daemon, row.id);
  // An old conversation finishing (a Stop, an idle) must not change the window's state. A window
  // that has no conversation yet has none to protect.
  if (row.nativeId !== undefined && !p.turnStart) return { session: null };
  return { session: takeNative(daemon, rows, row, p.nativeId) };
}

/**
 * A hook from a live host process that finds its conversation held by a session whose host
 * processes are all gone (the window was closed or restarted while the daemon was down, and no
 * sweep has run since): the same window under a new host. The session runs under the hook's host
 * from now on, so the caller never gets a dead host pid to wait on.
 */
function adoptDeadHost(
  daemon: Daemon,
  holder: SessionRow,
  p: IpcParams<"session.bind">,
): SessionRow {
  if (p.hostPid === undefined || p.holderOnly || !daemon.isAlive(p.hostPid)) return holder;
  const pids = [
    ...(holder.hostPid === undefined ? [] : [holder.hostPid]),
    ...(holder.hostPids ?? []),
  ];
  if (pids.length === 0 || pids.includes(p.hostPid) || pids.some((q) => daemon.isAlive(q))) {
    return holder;
  }
  daemon.store.updateSession(holder.id, { hostPid: p.hostPid, hostPids: null });
  emitSession(daemon, holder.id, "updated");
  return requireSession(daemon, holder.id);
}

/**
 * The window's session takes the conversation: any other holder lets it go, and a turn of the old
 * conversation is cleared (`keepBusy` leaves a busy state alone).
 */
function takeNative(
  daemon: Daemon,
  rows: SessionRow[],
  row: SessionRow,
  nativeId: string,
  keepBusy = false,
): Session {
  const others = rows.filter((r) => r.id !== row.id && r.nativeId === nativeId);
  daemon.closedThreads.delete(nativeId);
  const moved = row.nativeId !== undefined;
  const stale = !keepBusy && moved && row.status === "busy";
  daemon.store.tx(() => {
    for (const o of others) daemon.store.updateSession(o.id, { nativeId: null });
    daemon.store.updateSession(row.id, {
      nativeId,
      // A turn of the old conversation can no longer report its end.
      ...(stale ? { status: "idle" as const, turnHops: 0 } : {}),
    });
  });
  if (moved) {
    // Listeners of the old conversation learn it on their next ask (`turn.wake` with a nativeId).
    daemon.listeners.delete(row.id);
    daemon.woken.delete(row.id);
  }
  for (const o of others) emitSession(daemon, o.id, "updated");
  emitSession(daemon, row.id, "updated");
  // Messages that waited while the daemon could not reach the session can go now.
  daemonWake(daemon, row.id);
  return view(daemon, requireSession(daemon, row.id));
}

/** The session of a folder whose last window closed, back online for a new window. */
function reopenClosed(daemon: Daemon, p: IpcParams<"session.window">): SessionRow | undefined {
  const closed = daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.cli === p.cli &&
        r.status === "offline" &&
        daemon.windowClosed.has(r.id) &&
        !isRetired(r) &&
        r.deliveryTier !== "acp" &&
        samePath(r.cwd, p.cwd, daemon.platform),
    );
  const row =
    closed.find((r) => p.nativeId !== undefined && r.nativeId === p.nativeId) ??
    closed[closed.length - 1];
  if (!row) return undefined;
  // D-100: a different conversation taking the closed window's place does not get its old mail.
  if (row.nativeId !== undefined && row.nativeId !== p.nativeId) refuseOldMail(daemon, row.id);
  const fields: Parameters<Store["updateSession"]>[1] = {
    status: "idle",
    turnHops: 0,
    awaySince: null,
    lastSeenAt: daemon.iso(),
  };
  const named = namesTaken(daemon);
  if (named.some((s) => s.id !== row.id && s.status !== "offline" && s.name === row.name)) {
    fields.name = generateSessionName(row.cli, baseName(row.repoRoot ?? row.cwd), named);
  }
  daemon.store.updateSession(row.id, fields);
  daemon.windowClosed.delete(row.id);
  daemon.offlineSince.delete(row.id);
  emitSession(daemon, row.id, "updated");
  daemonWake(daemon, row.id);
  return requireSession(daemon, row.id);
}

/**
 * The session of one window of a CLI that tells windows of a folder apart (OpenCode). The window
 * holds one session for as long as it lives: the folder's session when no live window holds it, a
 * copy of it for a second window. With `nativeId` the window is in that conversation now, so the
 * session follows it, unless another live window holds it.
 */
export function window(daemon: Daemon, p: IpcParams<"session.window">) {
  const rows = daemon.store
    .allSessions()
    .filter((r) => r.status !== "offline" && r.cli === p.cli && r.deliveryTier !== "acp");
  const folder = rows.filter((r) => samePath(r.cwd, p.cwd, daemon.platform));
  const held = (r: SessionRow): number | undefined => {
    const pid = daemon.windowPids.get(r.id);
    return pid !== undefined && (pid === p.windowPid || daemon.isAlive(pid)) ? pid : undefined;
  };
  let row = folder.find((r) => held(r) === p.windowPid);
  if (!row) {
    const free = folder.filter((r) => held(r) === undefined);
    row =
      free.find((r) => p.nativeId !== undefined && r.nativeId === p.nativeId) ??
      free.find((r) => r.nativeId === undefined) ??
      free[0];
    if (!row && folder[0]) row = addWindowRow(daemon, folder[0]);
  }
  // Every window of the folder closed and the folder's session went offline with it (its MCP
  // server lives on in OpenCode's service): a new window takes it back, the conversation it shows
  // first.
  if (!row) row = reopenClosed(daemon, p);
  if (!row) return { session: null };
  daemon.windowPids.set(row.id, p.windowPid);
  touchHook(daemon, row.id);
  if (p.nativeId === undefined || row.nativeId === p.nativeId)
    return { session: view(daemon, row) };
  const holder = rows.find((r) => r.id !== row.id && r.nativeId === p.nativeId);
  // Open in another live window: that one keeps it.
  if (holder && held(holder) !== undefined) return { session: view(daemon, row) };
  // The window is in the conversation: a turn Conveno just started in it (a wake) stays busy.
  return { session: takeNative(daemon, rows, row, p.nativeId, true) };
}

/**
 * A hook at a turn start of a conversation that a closed session holds, in a window with no session
 * of its own (its MCP server is gone, as after a Codex SessionEnd), from the same host process or
 * folder: the window resumed that conversation, so the closed session is back under this host with its id and mail.
 */
function resumeByHook(daemon: Daemon, p: IpcParams<"session.bind">) {
  if (!p.turnStart || p.hostPid === undefined) return { session: null };
  const { cwd, hostPid } = p;
  const closed = daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.cli === p.cli &&
        r.status === "offline" &&
        !isRetired(r) &&
        r.deliveryTier !== "acp" &&
        r.nativeId === p.nativeId &&
        // The hook's folder when it sends one (OpenCode), else the same host process (Codex
        // threads share one app-server, which outlives the window).
        (cwd === undefined ? r.hostPid === hostPid : samePath(r.cwd, cwd, daemon.platform)),
    )
    .pop();
  if (!closed) return { session: null };
  daemon.store.updateSession(closed.id, {
    status: "idle",
    turnHops: 0,
    awaySince: null,
    hostPid: p.hostPid,
    hostPids: null,
    lastSeenAt: daemon.iso(),
  });
  daemon.offlineSince.delete(closed.id);
  daemon.ended.delete(closed.id);
  daemon.windowClosed.delete(closed.id);
  daemon.closedThreads.delete(p.nativeId);
  daemon.attached.delete(closed.id);
  touchHook(daemon, closed.id);
  emitSession(daemon, closed.id, "updated");
  daemonWake(daemon, closed.id);
  return { session: view(daemon, requireSession(daemon, closed.id)) };
}

/** The closed (offline, not retired) session of the same CLI and folder that holds `nativeId`. */
function closedOwnerOf(daemon: Daemon, row: SessionRow, nativeId: string): SessionRow | undefined {
  return daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.id !== row.id &&
        r.cli === row.cli &&
        r.status === "offline" &&
        !isRetired(r) &&
        r.deliveryTier !== "acp" &&
        r.nativeId === nativeId &&
        samePath(r.cwd, row.cwd, daemon.platform),
    )
    .pop();
}

/**
 * Fold the session of an MCP process into the session that holds its conversation: the process
 * attaches to the survivor, the mail, the helpers it started and its done watches move to it, and
 * the caller's row goes. Its id stays an alias of
 * the survivor, so anyone still holding it reaches the survivor. A survivor that was away or offline
 * is back.
 */
export function merge(
  daemon: Daemon,
  from: SessionRow,
  into: SessionRow,
  pid: number | undefined,
): Session {
  const pids = attachedOf(daemon, into);
  for (const q of attachedOf(daemon, from)) pids.add(q);
  if (pid !== undefined) pids.add(pid);
  const back = into.status === "offline" || into.awaySince !== undefined;
  const at = daemon.iso();
  const until = new Date(daemon.now().getTime() + ALIAS_MS).toISOString();
  const started = daemon.store.allSessions().filter((r) => r.spawnedBy === from.id);
  daemon.store.tx(() => {
    daemon.store.moveMailbox(from.id, into.id);
    for (const r of started) daemon.store.updateSession(r.id, { spawnedBy: into.id });
    const fields: Parameters<Store["updateSession"]>[1] = { lastSeenAt: at, awaySince: null };
    // A survivor whose host is gone (the CLI's shared server restarted) runs under the caller's
    // host now, online or not.
    if (into.status !== "offline" && into.hostPid !== undefined && !daemon.isAlive(into.hostPid)) {
      if (from.hostPid !== undefined) fields.hostPid = from.hostPid;
      if (from.hostPids !== undefined) fields.hostPids = from.hostPids;
      if (from.pid !== undefined) fields.pid = from.pid;
    }
    if (into.status === "offline") {
      fields.status = "idle";
      fields.turnHops = 0;
      // The survivor runs under the caller's process now.
      if (from.hostPid !== undefined) fields.hostPid = from.hostPid;
      if (from.hostPids !== undefined) fields.hostPids = from.hostPids;
      if (from.pid !== undefined) fields.pid = from.pid;
      if (
        daemon.store
          .allSessions()
          .some(
            (r) =>
              r.id !== into.id &&
              r.id !== from.id &&
              r.status !== "offline" &&
              r.name === into.name,
          )
      ) {
        fields.name = from.name;
      }
    }
    daemon.store.updateSession(into.id, fields);
    daemon.store.setAlias(from.id, into.id, until);
    daemon.store.deleteSession(from.id);
  });
  for (const [target, set] of [...daemon.doneWatch]) {
    if (!set.has(from.id)) continue;
    setWatch(daemon, target, from.id, false);
    if (target !== into.id) setWatch(daemon, target, into.id, true);
  }
  // Those waiting for `from` to finish wait for the survivor now.
  for (const watcher of [...(daemon.doneWatch.get(from.id) ?? [])]) {
    setWatch(daemon, from.id, watcher, false);
    if (watcher !== into.id) setWatch(daemon, into.id, watcher, true);
  }
  moveNeeds(daemon, from.id, into.id);
  const stopped = daemon.wakeStopped.get(from.id);
  if (stopped && !daemon.wakeStopped.has(into.id)) daemon.wakeStopped.set(into.id, stopped);
  daemon.wakeStopped.delete(from.id);
  if (daemon.windowSeen.delete(from.id)) daemon.windowSeen.add(into.id);
  daemon.listeners.delete(from.id);
  daemon.woken.delete(from.id);
  daemon.attached.delete(from.id);
  daemon.windowPids.delete(from.id);
  daemon.windowClosed.delete(from.id);
  daemon.hookAt.delete(from.id);
  daemon.offlineSince.delete(from.id);
  daemon.lastSent.delete(from.id);
  daemon.finishedSent.delete(from.id);
  daemon.modelLabels.delete(from.id);
  daemon.relay?.sessionsChanged();
  if (back) daemon.offlineSince.delete(into.id);
  daemon.ended.delete(into.id);
  daemon.windowClosed.delete(into.id);
  for (const r of started) emitSession(daemon, r.id, "updated");
  emitSession(daemon, into.id, "updated");
  // The moved mail may now wake the survivor.
  daemonWake(daemon, into.id);
  return view(daemon, requireSession(daemon, into.id));
}
