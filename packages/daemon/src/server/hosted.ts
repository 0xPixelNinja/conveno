// Hosted wakes: a window hands the daemon what its own wake needs (`wake.host`, Antigravity) and
// the daemon runs that wake until the window closes. What the window handed over stays in memory,
// inside the host's wake; nothing of it is logged or stored. A daemon restart loses it, and the
// window is asked again (the handshake's `instance` changes).

import type { IpcParams, IpcResult } from "@conveno/protocol";
import type { Conn, Daemon } from "./context.js";

/** One wake per window: its process, else its conversation. */
const keyOf = (p: IpcParams<"wake.host">): string =>
  `${p.cli}:${p.hostPid !== undefined ? `pid ${p.hostPid}` : p.nativeId}`;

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
  const key = keyOf(p);
  const what = `the ${p.cli} window${p.hostPid !== undefined ? ` (pid ${p.hostPid})` : ""}`;
  const token = p.hostPid === undefined ? undefined : tokenOf(daemon, p.hostPid);
  const wake = host.start(
    {
      nativeId: p.nativeId,
      exe: p.exe,
      env: { ...p.env },
      ...(p.hostPid ? { hostPid: p.hostPid } : {}),
      ...(token !== undefined ? { token } : {}),
    },
    { ...daemon.hostAt, log: (line) => daemon.log.note(`wake of ${what}: ${line}`) },
  );
  if (!wake) return { hosted: false };
  // A newer request for the same window replaces the older one: it may carry a new conversation.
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
  return { hosted: true, ...(old ? { already: true } : {}) };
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
