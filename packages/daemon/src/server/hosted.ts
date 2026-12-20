// Hosted wakes: a window hands the daemon what its own wake needs (`wake.host`, Antigravity) and
// the daemon runs that wake until the window closes. What the window handed over stays in memory,
// inside the host's wake; nothing of it is logged or stored. A daemon restart loses it, and the
// window is asked again (the handshake's `instance` changes).

import type { DaemonWakeHost, ServeRoute } from "@conveno/core";
import { type IpcParams, type IpcResult, WAKE_ISSUE_MAX } from "@conveno/protocol";
import type { SessionRow } from "../store.js";
import type { Conn, Daemon } from "./context.js";
import { emitSession } from "./events.js";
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

/** Counts hand-overs, so each handed route is an instance of its own. */
let handedRoutes = 0;

/** What a relay of one chat hands over is good for the whole serve process, not that chat. */
const routeOf = (p: IpcParams<"wake.host">): ServeRoute => {
  const { ANTIGRAVITY_CONVERSATION_ID: _own, ...env } = p.env;
  handedRoutes++;
  return { exe: p.exe, env, instance: `handed ${handedRoutes}` };
};

/** Only the CLI's own program is run, whatever a client sends or a file names. */
const allowedExe = (host: DaemonWakeHost, exe: string): boolean =>
  host.exeNames.includes((exe.split(/[\\/]/).pop() ?? "").toLowerCase());

/** The session a hosted wake serves. */
function wakeRow(daemon: Daemon, p: IpcParams<"wake.host">): SessionRow | undefined {
  return daemon.store
    .allSessions()
    .find(
      (r) =>
        r.cli === p.cli &&
        r.nativeId === p.nativeId &&
        r.status !== "offline" &&
        (p.hostPid === undefined ||
          r.hostPid === p.hostPid ||
          (r.hostPids ?? []).includes(p.hostPid)),
    );
}

/** A route that already went stale for this chat: not tried again until it changes. */
function staleFor(daemon: Daemon, p: IpcParams<"wake.host">, instance: string): boolean {
  const row = wakeRow(daemon, p);
  return row !== undefined && daemon.wakeIssues.get(row.id)?.instance === instance;
}

export async function hostWake(
  daemon: Daemon,
  p: IpcParams<"wake.host">,
): Promise<IpcResult<"wake.host">> {
  const host = daemon.wakeHosts[p.cli];
  if (!host || !daemon.hostAt || daemon.stopping) return { hosted: false };
  if (!allowedExe(host, p.exe)) {
    daemon.log.note(
      `no wake for the ${p.cli} window: its program is not ${host.exeNames.join(" or ")}`,
    );
    return { hosted: false };
  }
  // The app's chats (`hub`) are not woken: only a real serve host is.
  const serve = p.hostPid !== undefined && isServeHost(daemon, p.hostPid, "serve");
  let req: IpcParams<"wake.host"> = p;
  let instance: string | undefined;
  if (serve && p.hostPid !== undefined) {
    // The address and token a chat's relay hands over serve every chat of the process. A hand-over
    // with none (the Stop hook of a chat) uses the server's own record, else the ones kept.
    if (p.env.ANTIGRAVITY_CSRF_TOKEN !== undefined) {
      const handed = routeOf(p);
      daemon.serveRoutes.set(p.hostPid, handed);
      instance = handed.instance;
    } else {
      const own = await host.resolveServe?.(p.hostPid).catch(() => undefined);
      const route =
        own !== undefined && allowedExe(host, own.exe) ? own : daemon.serveRoutes.get(p.hostPid);
      // No route at all, or one that already failed this chat: the hook asks for the relay step.
      if (route === undefined || staleFor(daemon, p, route.instance)) return { hosted: false };
      req = { ...p, exe: route.exe, env: { ...route.env, ...p.env } };
      instance = route.instance;
    }
    if (daemon.stopping) return { hosted: false };
  }
  const run = startWake(daemon, host, req, serve, instance);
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
  instance?: string,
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
    {
      ...at,
      log: (line) => daemon.log.note(`wake of ${what}: ${line}`),
      stale: (reason) => {
        const row = wakeRow(daemon, p);
        if (!row) return;
        daemon.wakeIssues.set(row.id, {
          reason: reason.slice(0, WAKE_ISSUE_MAX),
          ...(instance !== undefined ? { instance } : {}),
        });
        emitSession(daemon, row.id, "updated");
        daemon.relay?.sessionsChanged();
      },
    },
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
 * Wake every chat of a serve process that has a session and no wake yet: with the route agy's own
 * record gives (`resolveServe`), else the one a relay of one of its chats handed over. Called when a
 * route arrives, when a chat is new or a hook of the host arrives, and when the host's MCP server
 * registers. A route that already went stale for a chat is not tried again for it until it changes
 * (the chat's next turn end hands it over again). Nothing happens until a route is known.
 */
export function startServeWakes(daemon: Daemon, pid: number): void {
  const host = daemon.wakeHosts.antigravity;
  if (!host || !daemon.hostAt || daemon.stopping) return;
  const waiting = (route: ServeRoute) =>
    daemon.store.allSessions().flatMap((r) => {
      if (
        r.status === "offline" ||
        r.hostPid !== pid ||
        r.variant !== "serve" ||
        !isChatRow(r) ||
        r.nativeId === undefined
      ) {
        return [];
      }
      const p: IpcParams<"wake.host"> = {
        cli: "antigravity",
        nativeId: r.nativeId,
        exe: route.exe,
        env: route.env,
        hostPid: pid,
      };
      if (daemon.hosted.has(keyOf(p, true))) return [];
      if (daemon.wakeIssues.get(r.id)?.instance === route.instance) return [];
      return [p];
    });
  const startAll = (route: ServeRoute | undefined): void => {
    if (route === undefined || daemon.stopping || !allowedExe(host, route.exe)) return;
    for (const p of waiting(route)) startWake(daemon, host, p, true, route.instance);
  };
  if (!host.resolveServe) {
    startAll(daemon.serveRoutes.get(pid));
    return;
  }
  // Is any chat waiting at all? Only then is agy's record read.
  const any = daemon.store
    .allSessions()
    .some(
      (r) =>
        r.status !== "offline" &&
        r.hostPid === pid &&
        r.variant === "serve" &&
        r.nativeId !== undefined &&
        !daemon.hosted.has(`antigravity:pid ${pid}:${r.nativeId}`),
    );
  if (!any || daemon.serveResolving.has(pid)) return;
  daemon.serveResolving.add(pid);
  void host
    .resolveServe(pid)
    .catch(() => undefined)
    .then((own) => {
      daemon.serveResolving.delete(pid);
      startAll(own ?? daemon.serveRoutes.get(pid));
    });
}

/**
 * A hook of serve host `pid` arrived, or its MCP server registered again: the host may have
 * restarted its server inside the same process. Its wakes look at their route again, and chats with
 * no wake get one when a route is known.
 */
export function refreshServe(daemon: Daemon, pid: number): void {
  const prefix = `antigravity:pid ${pid}:`;
  for (const [key, wake] of daemon.hosted) if (key.startsWith(prefix)) wake.refresh?.();
  startServeWakes(daemon, pid);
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
