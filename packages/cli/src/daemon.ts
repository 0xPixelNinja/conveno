import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { dataPaths, UPDATING } from "@conveno/core";
import { type Ctx, connectOpts } from "./ctx.js";
import { daemonProblem } from "./daemonError.js";
import { closest, cmd, fail, plainError, warnBlock } from "./fmt.js";
import { enableLoginStart, startViaServiceManager } from "./login-start.js";
import { updateRunning } from "./tools.js";
import { VERSION } from "./version.js";

async function lockPid(ctx: Ctx): Promise<number | null> {
  try {
    const raw = await readFile(dataPaths(ctx.platform, ctx.dataDir).lock, "utf8");
    const pid = (JSON.parse(raw) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Is Conveno held stopped (`conveno daemon stop`, Stop in the app)? */
export const isHeldStopped = (ctx: Ctx): Promise<boolean> =>
  access(dataPaths(ctx.platform, ctx.dataDir).stopped).then(
    () => true,
    () => false,
  );

/** Nothing starts the daemon again until the person starts it (see `stopped` in core's paths). */
export async function holdStopped(ctx: Ctx): Promise<void> {
  // A test that fakes another platform has paths that are not real here: write nothing.
  const file = dataPaths(ctx.platform, ctx.dataDir).stopped;
  if (!isAbsolute(file)) return;
  try {
    await mkdir(ctx.dataDir, { recursive: true });
    await writeFile(file, "", { mode: 0o600 });
  } catch {
    // Not writable: the stop itself still goes ahead.
  }
}

/** Refuse a command that would get in the way of a running update. */
export const failUpdating = (ctx: Ctx): number =>
  fail(ctx, { what: UPDATING, exit: 1, ref: "e_updating" });

/** Let clients start the daemon again. Done by every explicit start. */
export const releaseStopped = (ctx: Ctx): Promise<void> =>
  rm(dataPaths(ctx.platform, ctx.dataDir).stopped, { force: true }).catch(() => undefined);

/**
 * Stop the daemon and keep it stopped: the hold goes down first, so no AI tool's MCP server starts
 * it again in the moment between. A stop that fails takes the hold back, as the daemon still runs.
 */
export async function stopAndHold(ctx: Ctx, onStopping?: () => void): Promise<number> {
  await holdStopped(ctx);
  const code = await stopDaemonIfRunning(ctx, onStopping);
  if (code !== 0) await releaseStopped(ctx);
  return code;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Does something on the socket answer the Conveno handshake? */
async function reachable(ctx: Ctx): Promise<boolean> {
  try {
    const c = await ctx.connect(connectOpts(ctx, false));
    await c.close().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

const lockExists = (ctx: Ctx): Promise<boolean> =>
  access(dataPaths(ctx.platform, ctx.dataDir).lock).then(
    () => true,
    () => false,
  );

/** Poll until `done()` holds or `ms` pass. Returns whether it held. */
async function waitFor(done: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await done()) return true;
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
}

const norm = (text: string): string => text.replaceAll("\\", "/").toLowerCase();

/**
 * Does this command line belong to the Conveno daemon? It must run the daemon's entry script: the
 * one this install resolved, any installed `@conveno/cli`'s `daemon.js`, or the `bin.js` of the
 * `@conveno/daemon` package that releases before 0.1.1 started.
 */
export function isConvenoDaemonCommand(commandLine: string, daemonEntry?: string): boolean {
  const line = norm(commandLine);
  if (daemonEntry !== undefined && line.includes(norm(daemonEntry))) return true;
  return /@conveno\/cli\/(?:[^ ]+\/)?daemon\.js|@conveno\/daemon\/(?:[^ ]+\/)?bin\.js/.test(line);
}

const STOP_FIX = (t: Ctx["theme"]) => `then run ${cmd(t, "conveno daemon status")}`;

/**
 * `conveno daemon stop`. The normal path asks the daemon to shut itself down over the control
 * channel (`daemon.shutdown`), the way Docker and pm2 do. That needs no signal and no external
 * tool, so it works for a normal user in a Windows SSH session. Only when the daemon does not answer,
 * and its lock pid is verified to be the daemon, is the process ended directly.
 */
async function stopDaemon(ctx: Ctx, plain = false): Promise<number> {
  const t = ctx.theme;
  const lock = dataPaths(ctx.platform, ctx.dataDir).lock;
  const pid = await lockPid(ctx);
  const named = pid === null ? "" : ` (pid ${pid})`;

  let client: Awaited<ReturnType<Ctx["connect"]>> | undefined;
  try {
    client = await ctx.connect(connectOpts(ctx, false));
  } catch {
    client = undefined;
  }

  if (client) {
    try {
      await client["daemon.shutdown"]({});
    } catch (e) {
      await client.close().catch(() => undefined);
      return fail(ctx, {
        what: `The background service${named} did not accept the stop request`,
        detail: [plainError(e)],
        fix: `${pid === null ? "Stop the process that owns the daemon socket yourself" : `Stop pid ${pid} yourself`}, ${STOP_FIX(t)}.`,
        exit: 1,
        ref: "e_daemon_stop",
      });
    }
    await client.close().catch(() => undefined);
    // Stopped means the process has exited, not only that it let go of the socket and the lock:
    // until it exits it can still hold files open (on Windows that blocks deleting them).
    const gone = await waitFor(
      async () =>
        !(await reachable(ctx)) && !(await lockExists(ctx)) && (pid === null || !ctx.isAlive(pid)),
      ctx.stopTimeoutMs,
    );
    if (!gone) {
      return fail(ctx, {
        what: `The background service${named} is still running after ${Math.round(ctx.stopTimeoutMs / 1000)}s`,
        detail: [
          "It accepted the stop request, but its process, socket or lock file is still there.",
        ],
        fix: `${pid === null ? "Stop the process that owns the daemon socket yourself" : `Stop pid ${pid} yourself`}, ${STOP_FIX(t)}.`,
        exit: 1,
        ref: "e_daemon_stop",
      });
    }
    ctx.out(
      `${t.status("ok")} Stopped ${plain ? "Conveno's background service" : "the daemon"}${named}.\n`,
    );
    return 0;
  }

  // Nothing answers the Conveno handshake. The lock file may be stale, and its pid may have been
  // reused by an unrelated process, so a process is ended only when it is shown to be the daemon.
  if (pid === null) {
    ctx.out(`${t.status("info")} Conveno's background service is not running. Nothing to stop.\n`);
    return 0;
  }
  const stale = async (): Promise<number> => {
    await rm(lock, { force: true }).catch(() => undefined);
    ctx.out(
      `${t.status("info")} Nothing answered as the Conveno daemon, so no process was stopped. Removed the stale lock file (it named pid ${pid}).\n`,
    );
    return 0;
  };
  if (!ctx.isAlive(pid)) return stale();
  const commandLine = await ctx.commandLineOf(pid);
  if (commandLine === null) {
    return fail(ctx, {
      what: `The background service did not answer, and pid ${pid} could not be checked`,
      detail: [
        "Conveno could not read that process's command line, so it cannot tell whether it is the daemon. It stopped nothing.",
      ],
      fix: `If pid ${pid} is the Conveno daemon, end it yourself (Task Manager on Windows, \`kill ${pid}\` elsewhere), ${STOP_FIX(t)}.`,
      exit: 1,
      ref: "e_daemon_lock",
    });
  }
  if (!isConvenoDaemonCommand(commandLine, ctx.daemonEntry)) return stale();

  try {
    ctx.kill(pid);
  } catch (e) {
    return fail(ctx, {
      what: `Could not stop the daemon (pid ${pid})`,
      detail: [plainError(e)],
      fix: `Stop that process yourself, ${STOP_FIX(t)}.`,
      exit: 1,
      ref: "e_daemon_stop",
    });
  }
  if (!(await waitFor(() => !ctx.isAlive(pid), ctx.stopTimeoutMs))) {
    return fail(ctx, {
      what: `The background service (pid ${pid}) is still running after ${Math.round(ctx.stopTimeoutMs / 1000)}s`,
      detail: ["It did not answer, was ended, and has not exited."],
      fix: `Stop that process yourself, ${STOP_FIX(t)}.`,
      exit: 1,
      ref: "e_daemon_stop",
    });
  }
  // An ended daemon cannot clean up after itself (TerminateProcess gives it no chance).
  await rm(lock, { force: true }).catch(() => undefined);
  ctx.out(
    `${t.status("ok")} Stopped ${plain ? "Conveno's background service" : "the daemon"} (pid ${pid}). It was not answering, so it was ended directly.\n`,
  );
  return 0;
}

/**
 * Stop the daemon if one is running, and say nothing when none is. Used before `conveno uninstall`
 * changes any file, because a running daemon keeps files open (on Windows that blocks removing them).
 * Returns 0 when nothing is left running, else the exit code of the failed stop.
 */
export async function stopDaemonIfRunning(ctx: Ctx, onStopping?: () => void): Promise<number> {
  if (!(await reachable(ctx))) {
    const pid = await lockPid(ctx);
    if (pid === null || !ctx.isAlive(pid)) return 0;
  }
  onStopping?.();
  return stopDaemon(ctx, true);
}

/**
 * For the commands a person runs (`conveno`, `conveno setup`): when a daemon is running from a
 * different version than this CLI (an upgrade left the old one up), stop it so the next connect
 * starts this version's. Says nothing itself; the returned line is for the setup details. Never
 * starts a daemon, and never throws. MCP servers and hooks must not call this: an old MCP would
 * take the daemon back to its own version.
 */
export async function replaceStaleDaemon(ctx: Ctx): Promise<string | null> {
  if (updateRunning(ctx)) return null;
  let running: string | undefined;
  try {
    const c = await ctx.connect(connectOpts(ctx, false));
    running = c.daemonVersion;
    await c.close().catch(() => undefined);
  } catch {
    return null;
  }
  if (running === undefined || running === VERSION) return null;
  const quiet: Ctx = { ...ctx, out: () => undefined, err: () => undefined };
  const code = await stopDaemon(quiet, true).catch(() => 1);
  return code === 0
    ? `Restarted the background service: it was ${running}, now ${VERSION}.`
    : `The background service is still ${running} (this is ${VERSION}). Run conveno daemon stop.`;
}

const SUBCOMMANDS = ["start", "stop", "restart", "status"];

/**
 * `conveno daemon start`, also the second half of `restart`. Turns on the login start, then
 * starts it through the login service (systemd, launchd) when there is one, else connects with
 * auto-start. `done` is the line printed when it is running.
 */
async function startDaemon(ctx: Ctx, done: (pid: number | null) => string): Promise<number> {
  const t = ctx.theme;
  const login = await enableLoginStart(ctx, { start: false });
  if (!login.ok) {
    ctx.err(`${t.status("warn")} Conveno will not start by itself at login: ${login.why}.\n`);
  }
  // Only when the service manager has not started it does the CLI spawn the daemon itself.
  const managed = await startViaServiceManager(ctx);
  try {
    const c = await ctx.connect(connectOpts(ctx, managed !== "started"));
    await c.close().catch(() => undefined);
  } catch (e) {
    const problem = daemonProblem(t, e);
    return fail(ctx, {
      what: "The Conveno daemon did not start",
      detail: [problem.why],
      // A start that fails because no daemon is running is a start failure: doctor is the next step.
      fix: problem.notRunning
        ? `Run ${cmd(t, "conveno doctor")} to check the install, then try again.`
        : problem.fix,
      exit: 1,
      ref: "e_daemon_start",
    });
  }
  ctx.out(`${t.status("ok")} ${done(await lockPid(ctx))}\n`);
  return 0;
}

export async function runDaemon(ctx: Ctx, argv: string[]): Promise<number> {
  const t = ctx.theme;
  const sub = argv[0];
  if (updateRunning(ctx) && (sub === "start" || sub === "stop" || sub === "restart")) {
    return failUpdating(ctx);
  }
  if (sub === "start") {
    await releaseStopped(ctx);
    const restarted = await replaceStaleDaemon(ctx);
    if (restarted) ctx.out(`${t.status("info")} ${restarted}\n`);
    return startDaemon(ctx, (pid) => `Daemon running${pid ? `, pid ${pid}` : ""}.`);
  }

  if (sub === "restart") {
    // Stop quietly (a daemon that is not running is fine), then start the way `start` does. A
    // stop that fails leaves the daemon as it was and says why. A restart holds nothing, and ends
    // a hold from an earlier stop.
    await releaseStopped(ctx);
    const code = await stopDaemonIfRunning({ ...ctx, out: () => undefined });
    if (code !== 0) return code;
    return startDaemon(ctx, () => "Conveno restarted.");
  }

  if (sub === "status") {
    const pid = await lockPid(ctx);
    try {
      const c = await ctx.connect(connectOpts(ctx, false));
      await c.close().catch(() => undefined);
      ctx.out(`${t.status("ok")} daemon running${pid ? `, pid ${pid}` : ""}\n`);
      return 0;
    } catch (e) {
      const problem = daemonProblem(t, e);
      if (updateRunning(ctx)) {
        ctx.out(`${t.status("info")} ${UPDATING}\n`);
      } else if (await isHeldStopped(ctx)) {
        ctx.out(
          `${t.glyph("offline")} daemon stopped. Run ${cmd(t, "conveno daemon start")}, or start it from the Conveno app.\n`,
        );
      } else if (problem.notRunning) {
        ctx.out(`${t.glyph("offline")} daemon not running\n`);
      } else {
        ctx.out(`${t.status("error")} daemon cannot be reached\n`);
        ctx.err(
          warnBlock(t, "Conveno's background service cannot be reached.", problem.fix, problem.why),
        );
      }
      return 1;
    }
  }

  if (sub === "stop") {
    await holdStopped(ctx);
    const code = await stopDaemon(ctx);
    if (code !== 0) await releaseStopped(ctx);
    return code;
  }

  const suggestion = sub ? closest(sub, SUBCOMMANDS) : undefined;
  return fail(ctx, {
    what: sub ? `Unknown daemon command "${sub}"` : "conveno daemon needs a command",
    fix: `Run ${cmd(t, "conveno daemon start")}, ${cmd(t, "conveno daemon stop")}, ${cmd(t, "conveno daemon restart")} or ${cmd(t, "conveno daemon status")}.`,
    ...(suggestion ? { didYouMean: `Did you mean ${suggestion}?` } : {}),
    exit: 2,
    ref: "e_usage",
  });
}
