// Windows an observer reports open (Codex: the app-server's loaded threads), before any message
// reaches them. Codex runs one Conveno MCP process for every window in a folder and gives it no
// thread id, so the app-server's list is the only way to tell windows apart: each window gets a
// session of its own, keyed by its thread id, that Conveno can wake before its first prompt.

import { existsSync } from "node:fs";
import {
  activeSpawnRecords,
  baseName,
  ConvenoError,
  detectRepo,
  generateSessionName,
  type OpenedThread,
  PENDING_GRACE_MS,
  type SpawnRecord,
} from "@conveno/core";
import { type CliKind, RpcErrorCode, SessionId } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import { merge } from "./binding.js";
import type { Daemon } from "./context.js";
import { emitSession } from "./events.js";
import {
  attachedOf,
  depart,
  isRetired,
  namesTaken,
  register,
  samePath,
  windowGone,
} from "./sessions.js";
import { daemonWake } from "./wake.js";

const online = (r: SessionRow): boolean => r.status !== "offline";

/** Online sessions of `cli` that hold conversation `nativeId`. */
const holders = (daemon: Daemon, cli: CliKind, nativeId: string): SessionRow[] =>
  daemon.store.allSessions().filter((r) => r.cli === cli && r.nativeId === nativeId && online(r));

/**
 * A session an MCP process made that no conversation is attached to yet: the folder's MCP
 * session. Helpers started by Conveno over ACP are not windows.
 */
function unboundIn(daemon: Daemon, cli: CliKind, cwd: string): SessionRow[] {
  return daemon.store
    .allSessions()
    .filter(
      (r) =>
        r.cli === cli &&
        online(r) &&
        r.nativeId === undefined &&
        r.deliveryTier !== "acp" &&
        samePath(r.cwd, cwd, daemon.platform),
    );
}

const heldOffline = (daemon: Daemon, cli: CliKind, nativeId: string): boolean =>
  daemon.store
    .allSessions()
    .some(
      (r) => r.cli === cli && r.nativeId === nativeId && r.status === "offline" && !isRetired(r),
    );

/** Windows in `cwd` that no online session holds yet. */
function unclaimedIn(daemon: Daemon, cli: CliKind, cwd: string): string[] {
  const out: string[] = [];
  for (const [id, w] of daemon.windows) {
    if (w.cli !== cli || !samePath(w.cwd, cwd, daemon.platform)) continue;
    if (daemon.closedThreads.has(id)) continue;
    if (holders(daemon, cli, id).length > 0) continue;
    // A session that is offline for any other reason than the server going away (a quit window,
    // as the daemon may have restarted since) holds its conversation: the server still listing it
    // is no window.
    if (!daemon.droppedThreads.has(id) && heldOffline(daemon, cli, id)) continue;
    out.push(id);
  }
  return out;
}

/** An observer says a window is open. Windows that arrive together are settled together. */
export function windowOpened(daemon: Daemon, cli: CliKind, t: OpenedThread): void {
  daemon.windows.set(t.nativeId, { cli, cwd: t.cwd });
  // The same tick may bring the folder's other windows: decide once they are all known.
  queueMicrotask(() => {
    if (daemon.stopping) return;
    void settle(daemon, cli, t.cwd).catch((e) => daemon.log.error(`${cli} window failed`, e));
  });
}

/** An observer says a window is gone (unloaded, or the server ended). */
export function windowClosed(daemon: Daemon, cli: CliKind, nativeId: string): void {
  daemon.closedThreads.delete(nativeId);
  daemon.droppedThreads.delete(nativeId);
  const cwd = daemon.windows.get(nativeId)?.cwd;
  if (cwd === undefined || !daemon.windows.delete(nativeId)) return;
  for (const row of holders(daemon, cli, nativeId)) {
    // The MCP process attached to it is the server's, shared by the folder's windows, and
    // outlives this one: its beats must not bring the window's session back.
    const live = [...attachedOf(daemon, row)].some((pid) => daemon.isAlive(pid));
    if (live) daemon.windowClosed.add(row.id);
    daemon.droppedThreads.add(nativeId);
    depart(daemon, row.id, "offline");
  }
  foldLeftover(daemon, cli, cwd);
}

/**
 * Two windows came up together (Codex may load a second thread at start), so the folder's MCP
 * session was neither. Once only one window is left, they are the same window: one session.
 */
function foldLeftover(daemon: Daemon, cli: CliKind, cwd: string): void {
  const open = [...daemon.windows].filter(
    ([, w]) => w.cli === cli && samePath(w.cwd, cwd, daemon.platform),
  );
  const mcp = unboundIn(daemon, cli, cwd);
  const [only] = open;
  if (open.length !== 1 || mcp.length !== 1 || !only) return;
  const held = holders(daemon, cli, only[0]);
  const into = held[0];
  const from = mcp[0] as SessionRow;
  // Only a session the observer made, with no MCP process of its own.
  if (held.length !== 1 || !into || into.pid !== undefined || daemon.attached.get(into.id)?.size)
    return;
  merge(daemon, from, into, from.pid);
}

async function settle(daemon: Daemon, cli: CliKind, cwd: string): Promise<void> {
  const fresh = unclaimedIn(daemon, cli, cwd).filter((id) => !daemon.adopting.has(id));
  if (fresh.length === 0) return;
  // An offline session on the window (it was closed and came back, or the server dropped for a
  // moment) returns under its own name.
  const revived = fresh.filter((id) => revive(daemon, cli, id));
  const left = fresh.filter((id) => !revived.includes(id));
  if (left.length === 0) return;
  // Exactly one window and one MCP session in the folder: they are the same window, unless the
  // window is one a spawn opened.
  const mcp = unboundIn(daemon, cli, cwd);
  if (
    left.length === 1 &&
    mcp.length === 1 &&
    unclaimedIn(daemon, cli, cwd).length === 1 &&
    spawnedWindow(daemon, cli, cwd) === undefined
  ) {
    const row = mcp[0] as SessionRow;
    daemon.store.updateSession(row.id, { nativeId: left[0] as string });
    emitSession(daemon, row.id, "updated");
    daemonWake(daemon, row.id);
    return;
  }
  for (const id of left) {
    daemon.adopting.add(id);
    try {
      const found = await detectRepo(cwd, { exists: (path) => existsSync(path) });
      const repo = found.root ? { root: found.root } : undefined;
      // It may have been claimed or closed while the folder was looked at.
      if (!daemon.windows.has(id) || holders(daemon, cli, id).length > 0) continue;
      const { session } = registerWindow(daemon, cli, cwd, repo);
      daemon.store.updateSession(session.id, { nativeId: id });
      emitSession(daemon, session.id, "updated");
      daemonWake(daemon, session.id);
    } finally {
      daemon.adopting.delete(id);
    }
  }
}

/**
 * The spawn record of a window that `conveno spawn --window` or `spawn_session` opened in this
 * folder and that has no session yet. Its CLI's MCP server and hooks run under the shared server,
 * not under the window, so they cannot find the record by their ancestors; the folder and the
 * time of the spawn can. With several, the oldest.
 */
function spawnedWindow(daemon: Daemon, cli: CliKind, cwd: string): SpawnRecord | undefined {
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

function registerWindow(
  daemon: Daemon,
  cli: CliKind,
  cwd: string,
  repo: { root: string } | undefined,
) {
  const base = { cli, cwd, spawned: false, acp: false };
  const rec = spawnedWindow(daemon, cli, cwd);
  if (!rec) return register(daemon, base, repo);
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

/** Bring back an offline session that held this window's conversation. */
function revive(daemon: Daemon, cli: CliKind, nativeId: string): boolean {
  const row = daemon.store
    .allSessions()
    .find((r) => r.cli === cli && r.nativeId === nativeId && r.status === "offline");
  if (!row || isRetired(row) || daemon.ended.has(row.id)) return false;
  // Closed by the server unloading it is the same window listed again; closed for want of a
  // window process is not.
  if (daemon.windowClosed.has(row.id) && !daemon.droppedThreads.has(nativeId)) return false;
  const taken = daemon.store
    .allSessions()
    .some((r) => r.id !== row.id && online(r) && r.name === row.name);
  if (taken) return false;
  daemon.store.updateSession(row.id, { status: "idle", awaySince: null, lastSeenAt: daemon.iso() });
  daemon.offlineSince.delete(row.id);
  daemon.windowClosed.delete(row.id);
  emitSession(daemon, row.id, "updated");
  daemonWake(daemon, row.id);
  return true;
}

/**
 * Keep the sessions of reported windows alive. Their MCP process may serve another window, so its
 * heartbeat is not theirs; the server listing the window is.
 */
export function touchWindows(daemon: Daemon): void {
  if (daemon.windows.size === 0) return;
  const at = daemon.iso();
  for (const r of daemon.store.allSessions()) {
    if (r.status === "offline" || r.nativeId === undefined) continue;
    if (daemon.windows.get(r.nativeId)?.cli !== r.cli) continue;
    const wasAway = r.awaySince !== undefined;
    daemon.store.updateSession(r.id, { lastSeenAt: at, ...(wasAway ? { awaySince: null } : {}) });
    if (wasAway) emitSession(daemon, r.id, "updated");
  }
}

/**
 * For a CLI with a window check (Codex): is a window open in each folder where it has sessions?
 * Its server keeps a conversation loaded after the window quit, and runs no hook when a window
 * resumes one, so the sweep looks. No window: its idle sessions go offline and their mail waits.
 * A window back: the sessions that went offline for want of one return, and what waited is
 * handed over. A check that cannot tell changes nothing. One run at a time.
 */
export async function sweepWindows(daemon: Daemon): Promise<void> {
  if (daemon.windowSweeping || daemon.stopping) return;
  const clis = Object.keys(daemon.windowChecks) as CliKind[];
  if (clis.length === 0) return;
  daemon.windowSweeping = true;
  try {
    const folders = new Map<string, { cli: CliKind; cwd: string }>();
    for (const r of daemon.store.allSessions()) {
      if (!clis.includes(r.cli) || r.deliveryTier === "acp" || isRetired(r)) continue;
      if (daemon.ended.has(r.id)) continue;
      const key = `${r.cli}\n${daemon.platform === "linux" ? r.cwd : r.cwd.toLowerCase()}`;
      if (!folders.has(key)) folders.set(key, { cli: r.cli, cwd: r.cwd });
    }
    for (const { cli, cwd } of folders.values()) {
      const check = daemon.windowChecks[cli];
      if (!check) continue;
      const open = await check(cwd).catch(() => undefined);
      if (open === undefined || daemon.stopping) continue;
      const rows = daemon.store
        .allSessions()
        .filter(
          (r) => r.cli === cli && r.deliveryTier !== "acp" && samePath(r.cwd, cwd, daemon.platform),
        );
      const online = rows.filter((r) => r.status !== "offline");
      if (open) for (const r of online) daemon.windowSeen.add(r.id);
      if (open === false) {
        // Idle only: a turn in progress is not cut off by a probe, and ends on its own. Only a
        // window that was seen can have closed: a session with no process of the CLI behind it
        // (a stand-in, a window the check does not know) is left as it is.
        if (online.length > 0) windowGone(daemon, online[0] as SessionRow);
      } else {
        // A session comes back only with its own conversation: a window started with
        // `codex resume <its id>`. A new window in the folder, or another conversation resumed
        // there, is not it. A window that resumes from inside (/resume) tells Conveno by its hooks.
        const closed = rows.filter(
          (r) =>
            r.status === "offline" &&
            r.nativeId !== undefined &&
            daemon.windows.get(r.nativeId)?.cli === cli,
        );
        if (closed.length === 0) continue;
        const resumed = await daemon.windowThreads[cli]?.().catch(() => undefined);
        if (resumed === undefined || daemon.stopping) continue;
        for (const r of closed) {
          if (resumed.includes((r.nativeId as string).toLowerCase())) reopen(daemon, r);
        }
      }
    }
  } finally {
    daemon.windowSweeping = false;
  }
}

/** A window is back for an offline session: it is idle again, and what waited is handed over. */
function reopen(daemon: Daemon, row: SessionRow): void {
  if (isRetired(row) || daemon.ended.has(row.id)) return;
  // Another window may have taken its name meanwhile (a new window in the folder): it returns
  // under a fresh one rather than not at all.
  const named = namesTaken(daemon);
  const taken = named.some((r) => r.id !== row.id && r.status !== "offline" && r.name === row.name);
  daemon.store.updateSession(row.id, {
    status: "idle",
    awaySince: null,
    lastSeenAt: daemon.iso(),
    ...(taken
      ? { name: generateSessionName(row.cli, baseName(row.repoRoot ?? row.cwd), named) }
      : {}),
  });
  daemon.offlineSince.delete(row.id);
  daemon.windowClosed.delete(row.id);
  if (row.nativeId !== undefined) {
    daemon.closedThreads.delete(row.nativeId);
    daemon.droppedThreads.delete(row.nativeId);
  }
  emitSession(daemon, row.id, "updated");
  daemonWake(daemon, row.id);
}
