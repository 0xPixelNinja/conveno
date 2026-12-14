// Hosted wakes: a window hands the daemon what its own wake needs (`wake.host`, Antigravity) and
// the daemon runs that wake until the window closes. What the window handed over stays in memory,
// inside the host's wake; nothing of it is logged or stored. A daemon restart loses it, and the
// window is asked again (the handshake's `instance` changes).

import type { DaemonWakeHost } from "@conveno/core";
import type { IpcParams, IpcResult } from "@conveno/protocol";
import type { Conn, Daemon } from "./context.js";
import { isChatRow, isServeHost } from "./serve.js";

/**
 * One wake per window: its process, else its conversation. A serve host holds many chats, so each
 * has its own wake: its process and its conversation.
 */
const keyOf = (p: IpcParams<"wake.host">, serve: boolean): string =>
  `${p.cli}:${p.hostPid !== undefined ? `pid ${p.hostPid}` : p.nativeId}${serve ? `:${p.nativeId}` : ""}`;

const describe = (p: IpcParams<"wake.host">, serve: boolean): string =>
  serve
    ? `the ${p.cli} serve chat ${p.nativeId.slice(0, 8)} (pid ${p.hostPid})`
    : `the ${p.cli} window${p.hostPid !== undefined ? ` (pid ${p.hostPid})` : ""}`;

/** What a relay of one chat hands over is good for the whole serve process, not that chat. */
const routeOf = (p: IpcParams<"wake.host">): { exe: string; env: Record<string, string> } => {
  const { ANTIGRAVITY_CONVERSATION_ID: _own, ...env } = p.env;
  return { exe: p.exe, env };
};

export function hostWake(daemon: Daemon, p: IpcParams<"wake.host">): IpcResult<"wake.host"> {
  const host = daemon.wakeHosts[p.cli];
  if (!host || !daemon.hostAt || daemon.stopping) return { hosted: false };
  // Only the CLI's own program is run, whatever a client sends.
  const file = (p.exe.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!host.exeNames.includes(file)) {
    daemon.log.note(
      `no wake for the ${p.cli} window: its program is not ${host.exeNames.join(" or ")}`,
    );
    return { hosted: false };
  }
  // The app's chats (`hub`) are not woken: only a real serve host is.
  const serve = p.hostPid !== undefined && isServeHost(daemon, p.hostPid, "serve");
  let req: IpcParams<"wake.host"> = p;
  if (serve && p.hostPid !== undefined) {
    // The address and token a chat's relay hands over serve every chat of the process. A hand-over
    // with none (the Stop hook of another chat) uses the ones kept.
    if (p.env.ANTIGRAVITY_CSRF_TOKEN !== undefined) daemon.serveRoutes.set(p.hostPid, routeOf(p));
    else {
      const kept = daemon.serveRoutes.get(p.hostPid);
      if (kept) req = { ...p, exe: kept.exe, env: { ...kept.env, ...p.env } };
    }
  }
  const run = startWake(daemon, host, req, serve);
  if (!run.started) return { hosted: false };
  // The other chats of the process can be woken with the same address and token.
  if (serve && p.hostPid !== undefined) startServeWakes(daemon, p.hostPid);
  return { hosted: true, ...(run.already ? { already: true } : {}) };
}

/**
 * Start (or replace) the wake of one window or chat. A newer request for the same window replaces
 * the older one: it may carry a new conversation.
 */
function startWake(
  daemon: Daemon,
  host: DaemonWakeHost,
  p: IpcParams<"wake.host">,
  serve: boolean,
): { started: boolean; already?: boolean } {
  const at = daemon.hostAt;
  if (!at) return { started: false };
  const key = keyOf(p, serve);
  const what = describe(p, serve);
  const token = p.hostPid === undefined ? undefined : tokenOf(daemon, p.hostPid);
  const wake = host.start(
    {
      nativeId: p.nativeId,
      exe: p.exe,
      env: { ...p.env },
      ...(p.hostPid ? { hostPid: p.hostPid } : {}),
      ...(token !== undefined ? { token } : {}),
      ...(serve ? { serve: true as const } : {}),
    },
    { ...at, log: (line) => daemon.log.note(`wake of ${what}: ${line}`) },
  );
  if (!wake) return { started: false };
  const old = daemon.hosted.get(key);
  if (old) {
    daemon.hosted.delete(key);
    old.stop();
  }
  daemon.hosted.set(key, wake);
  daemon.log.note(`running the wake of ${what}`);
  void wake.done
    .catch((e: unknown) => daemon.log.error(`the wake of ${what} failed`, e))
    .finally(() => {
      if (daemon.hosted.get(key) !== wake) return;
      daemon.hosted.delete(key);
      daemon.log.note(`the wake of ${what} ended`);
    });
  return { started: true, ...(old ? { already: true } : {}) };
}

/**
 * Wake every chat of a serve process that has a session and no wake yet, with the route a relay of
 * one of its chats handed over. Called when that route arrives and when a chat is new. Nothing
 * happens until a route is known (a chat then asks for the relay at its turn end, as a window does).
 */
export function startServeWakes(daemon: Daemon, pid: number): void {
  const route = daemon.serveRoutes.get(pid);
  const host = daemon.wakeHosts.antigravity;
  if (!route || !host || !daemon.hostAt || daemon.stopping) return;
  for (const r of daemon.store.allSessions()) {
    if (
      r.status === "offline" ||
      r.hostPid !== pid ||
      r.variant !== "serve" ||
      !isChatRow(r) ||
      r.nativeId === undefined
    ) {
      continue;
    }
    const p: IpcParams<"wake.host"> = {
      cli: "antigravity",
      nativeId: r.nativeId,
      exe: route.exe,
      env: route.env,
      hostPid: pid,
    };
    if (daemon.hosted.has(keyOf(p, true))) continue;
    startWake(daemon, host, p, true);
  }
}

/** Keep the token a window was started with, until the connection that gave it closes. */
export function keepToken(
  daemon: Daemon,
  conn: Conn,
  p: IpcParams<"wake.token">,
): IpcResult<"wake.token"> {
  daemon.windowTokens.set(p.hostPid, { token: p.token, conn });
  return { ok: true };
}

/** Forget the tokens a closed connection gave: the program that started those windows ended. */
export function dropTokens(daemon: Daemon, conn: Conn): void {
  for (const [pid, t] of daemon.windowTokens) if (t.conn === conn) daemon.windowTokens.delete(pid);
}

/**
 * The token of the window whose process is `pid`. Also found through the session of that process
 * when the program that started the window gave the pid of a process between it and the CLI.
 */
function tokenOf(daemon: Daemon, pid: number): string | undefined {
  const own = daemon.windowTokens.get(pid);
  if (own) return own.token;
  const chain = daemon.store
    .allSessions()
    .filter((r) => r.status !== "offline" && r.hostPid === pid)
    .flatMap((r) => r.hostPids ?? []);
  for (const q of chain) {
    const t = daemon.windowTokens.get(q);
    if (t) return t.token;
  }
  return undefined;
}

/** How long the daemon waits at stop for its hosted wakes to end (one may be mid-send). */
const STOP_WAIT_MS = 3_000;

/** Stop every hosted wake, at daemon stop. */
export async function stopHosted(daemon: Daemon): Promise<void> {
  const all = [...daemon.hosted.values()];
  daemon.hosted.clear();
  for (const w of all) w.stop();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(all.map((w) => w.done.catch(() => undefined))),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_WAIT_MS);
      timer.unref();
    }),
  ]);
  clearTimeout(timer);
}
