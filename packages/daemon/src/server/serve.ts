// agy's `remote-control serve`: one process (the language server) that holds many chats, each in
// its own project folder. Its hooks and its one MCP server all run under that process, and name the
// chat (the root conversation) in every call. So each chat is a session of its own, keyed by the
// serve process and the conversation, like Codex's threads (windows.ts). The serve's own MCP
// session stands for no chat and is hidden (`isSharedMcpRow`). A host is known as a serve host by
// its MCP session: it registered with `variant: "serve"` (it read its own command line).
// The Antigravity desktop app has the same shape (one language server, one MCP server, many chats)
// and uses this code with `variant: "hub"`; its chats are listed as `app` + `serve` (store.ts). Only
// a real serve host is woken: the app's chats have no wake (hosted.ts).

import { existsSync } from "node:fs";
import { detectRepo } from "@conveno/core";
import type { IpcParams } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import { moveToFolder } from "./binding.js";
import type { Daemon } from "./context.js";
import { refreshServe, startServeWakes } from "./hosted.js";
import { isRetired, register, samePath, touchHook, view } from "./sessions.js";
import { reopen } from "./windows.js";

/** Does the row belong to a host with many chats: `agy remote-control serve` or the app's hub? */
export const isMultiChatVariant = (r: Pick<SessionRow, "variant">): boolean =>
  r.variant === "serve" || r.variant === "hub";

/** Sessions of the serve or app host `pid`: its MCP session and its chats. Any status. */
export function serveRows(daemon: Daemon, pid: number): SessionRow[] {
  return daemon.store
    .allSessions()
    .filter((r) => isMultiChatVariant(r) && r.hostPid === pid && !isRetired(r));
}

/** Is `pid` a multi-chat host: has a session registered as one. `only` narrows it to one kind. */
export const isServeHost = (
  daemon: Daemon,
  pid: number | undefined,
  only?: "serve" | "hub",
): boolean =>
  pid !== undefined && serveRows(daemon, pid).some((r) => only === undefined || r.variant === only);

/** A chat's session (not the host's MCP session). */
export const isChatRow = (r: SessionRow): boolean =>
  isMultiChatVariant(r) && r.nativeId !== undefined;

/** Does `session.bind` belong to the serve path: no caller of its own, a serve host? */
export function servesBind(daemon: Daemon, p: IpcParams<"session.bind">): boolean {
  return p.sessionId === undefined && p.cli === "antigravity" && isServeHost(daemon, p.hostPid);
}

/** The chat's session: under this host, or left by an earlier serve process that is gone. */
function chatOf(daemon: Daemon, pid: number, nativeId: string): SessionRow | undefined {
  const chats = daemon.store
    .allSessions()
    .filter((r) => isChatRow(r) && r.nativeId === nativeId && !isRetired(r));
  return (
    chats.find((r) => r.hostPid === pid) ??
    chats.find((r) => r.hostPid === undefined || !daemon.isAlive(r.hostPid))
  );
}

const absolute = (dir: string | undefined): string | undefined =>
  dir !== undefined &&
  /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(dir) &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
  /^[^\u0000-\u001f\u007f]*$/.test(dir)
    ? dir
    : undefined;

/**
 * `session.bind` for a serve host: the session of chat `nativeId`, made when it is new. A chat
 * needs no turn start to be known: a hook or an MCP call that names it is proof it exists. The
 * folder is the hook's workspace; an MCP call has none, so a new chat starts in the folder the
 * serve process runs in (its MCP session's) until a hook names the workspace, which then moves it.
 * With `holderOnly` only an existing session answers.
 */
export async function bindChat(daemon: Daemon, p: IpcParams<"session.bind">) {
  const pid = p.hostPid as number;
  const workspace = absolute(p.workspace);
  let row = chatOf(daemon, pid, p.nativeId);
  if (!row) {
    if (p.holderOnly) return { session: null };
    const key = `${pid}\n${p.nativeId}`;
    let making = daemon.chatsMaking.get(key) as Promise<SessionRow | undefined> | undefined;
    if (!making) {
      making = makeChat(daemon, pid, p.nativeId, workspace).finally(() =>
        daemon.chatsMaking.delete(key),
      );
      daemon.chatsMaking.set(key, making);
    }
    row = await making;
    if (!row) return { session: null };
  }
  const back = await arrive(daemon, row, pid);
  touchHook(daemon, back.id);
  if (workspace !== undefined && !samePath(back.cwd, workspace, daemon.platform)) {
    return { session: await moveToFolder(daemon, back, workspace) };
  }
  return { session: view(daemon, back) };
}

/** A chat already known is here again: back from offline, under this serve process. */
async function arrive(daemon: Daemon, row: SessionRow, pid: number): Promise<SessionRow> {
  if (row.hostPid !== pid) {
    const mcp = serveRows(daemon, pid).find((r) => r.nativeId === undefined);
    daemon.store.updateSession(row.id, {
      hostPid: pid,
      hostPids: mcp?.hostPids ?? null,
    });
    daemon.attached.delete(row.id);
  }
  if (row.status === "offline") reopen(daemon, row);
  else if (row.awaySince !== undefined) {
    daemon.store.updateSession(row.id, { awaySince: null, lastSeenAt: daemon.iso() });
  }
  const now = daemon.store.getSession(row.id) ?? row;
  // A hook of the host: its wakes look at their route again (agy may have restarted its server).
  refreshServe(daemon, pid);
  return now;
}

async function makeChat(
  daemon: Daemon,
  pid: number,
  nativeId: string,
  workspace: string | undefined,
): Promise<SessionRow | undefined> {
  const host = serveRows(daemon, pid);
  const mcp = host.find((r) => r.nativeId === undefined) ?? host[0];
  if (!mcp) return undefined;
  const cwd = workspace ?? mcp.cwd;
  const found = await detectRepo(cwd, { exists: (path) => existsSync(path) });
  // Another call may have made it while the folder was looked at.
  const again = chatOf(daemon, pid, nativeId);
  if (again) return again;
  const { session } = register(
    daemon,
    {
      cli: "antigravity",
      cwd,
      spawned: false,
      acp: false,
      hostPid: pid,
      ...(mcp.hostPids !== undefined ? { hostPids: mcp.hostPids } : {}),
      ...(mcp.cliVersion !== undefined ? { cliVersion: mcp.cliVersion } : {}),
      variant: mcp.variant === "hub" ? "hub" : "serve",
      resume: { nativeId },
    },
    found.root ? { root: found.root } : undefined,
    { fresh: true },
  );
  startServeWakes(daemon, pid);
  daemon.relay?.sessionsChanged();
  return daemon.store.getSession(session.id);
}
