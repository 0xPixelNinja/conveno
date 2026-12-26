import { realpathSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { dataPaths, UPDATING, writeUpdating } from "@conveno/core";
import { type Ctx, connectOpts } from "./ctx.js";
import {
  failUpdating,
  holdStopped,
  isHeldStopped,
  releaseStopped,
  stopDaemonIfRunning,
} from "./daemon.js";
import { cmd, fail } from "./fmt.js";
import { realInstallDeps } from "./installers.js";
import { enableLoginStart, startViaServiceManager } from "./login-start.js";
import { settingsFile, updateRunning } from "./tools.js";
import { isNewer, latestVersion, runUpdate, type UpdateOutcome } from "./update.js";
import { VERSION } from "./version.js";

// The update both the app (the u key) and `conveno update` run.

const realScript = (): string | undefined => {
  try {
    return process.argv[1] ? realpathSync(process.argv[1]) : undefined;
  } catch {
    return process.argv[1];
  }
};

export const updateDeps = (ctx: Ctx) => ({
  settingsFile: settingsFile(ctx),
  env: ctx.env,
  now: () => ctx.now().getTime(),
  ...(ctx.updater?.fetch ? { fetch: ctx.updater.fetch } : {}),
});

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Stop the service, install `version`, start the service again. `release` runs first, for a caller
 * that holds its own connection to the service: that connection would start it again at once.
 * A signal stops the install, not the process: the service is running again before this returns,
 * and `onSignal` then hears which one it was.
 */
export async function installUpdate(
  ctx: Ctx,
  version: string,
  o: {
    retry: string;
    onLine?: (line: string) => void;
    release?: () => Promise<void>;
    onStopping?: () => void;
    onSignal?: (signal: NodeJS.Signals) => void;
  },
): Promise<UpdateOutcome> {
  const paths = dataPaths(ctx.platform, ctx.dataDir);
  if (updateRunning(ctx)) return { kind: "failed", reason: UPDATING, command: "" };
  const wasStopped = await isHeldStopped(ctx);
  const quiet: Ctx = { ...ctx, out: () => undefined, err: () => undefined };
  const stop = new AbortController();
  let signal: NodeJS.Signals | undefined;
  const onSignal = (s: NodeJS.Signals): void => {
    if (signal) return;
    signal = s;
    stop.abort();
    // The terminal can be gone after any other signal, and a failed write would end this process.
    if (s === "SIGINT") o.onStopping?.();
  };
  for (const s of SIGNALS) process.on(s, onSignal);
  let out: UpdateOutcome | undefined;
  try {
    out = await runUpdate({
      scriptPath: ctx.updater ? ctx.updater.scriptPath : realScript(),
      version,
      current: VERSION,
      retry: o.retry,
      wasStopped,
      signal: stop.signal,
      install: ctx.updater?.install ?? realInstallDeps(),
      onLine: o.onLine ?? (() => undefined),
      async stopService() {
        try {
          // Again before each install: the marker counts for 15 minutes.
          writeUpdating(paths.updating);
        } catch {
          // Not writable: an open AI tool may start the service again during the install.
        }
        await o.release?.();
        await stopDaemonIfRunning(quiet);
      },
      async startService(daemonEntry) {
        // An update starts Conveno again, also when it was stopped before: it restarts it today.
        await releaseStopped(ctx);
        // Point the login service at the new install, then let it start the daemon.
        const bin = join(dirname(daemonEntry), "bin.js");
        const next: Ctx = {
          ...ctx,
          daemonEntry,
          ...(ctx.spawnRunner ? { spawnRunner: [ctx.spawnRunner[0] as string, bin] } : {}),
        };
        await enableLoginStart(next, { start: false });
        const managed = await startViaServiceManager(next);
        const c = await ctx.connect({
          ...connectOpts(next, managed !== "started"),
          duringUpdate: true,
        });
        const running = c.daemonVersion;
        await c.close().catch(() => undefined);
        return running;
      },
    });
    return out;
  } finally {
    // The new version was tried and taken back: it stays stopped, as the person left it.
    if (wasStopped && out?.kind !== "done") await holdStopped(ctx);
    rmSync(paths.updating, { force: true });
    for (const s of SIGNALS) process.off(s, onSignal);
    if (signal) o.onSignal?.(signal);
  }
}

/** `conveno update`: check npm, install the newer version if there is one, say how it went. */
export async function runUpdateCommand(ctx: Ctx): Promise<number> {
  const t = ctx.theme;
  const latest = await latestVersion(updateDeps(ctx), { force: true });
  if (!latest) {
    return fail(ctx, {
      what: "Could not check for a newer Conveno",
      detail: ["npm did not answer."],
      fix: "Check your connection, then run conveno update again.",
      exit: 1,
      ref: "e_update",
    });
  }
  if (!isNewer(latest, VERSION)) {
    ctx.out(`${t.status("ok")} Conveno ${VERSION} is the latest version.\n`);
    return 0;
  }
  if (updateRunning(ctx)) return failUpdating(ctx);
  ctx.out(`${t.status("info")} Updating Conveno ${VERSION} to ${latest}...\n`);
  let code = 1;
  const out = await installUpdate(ctx, latest, {
    retry: "run conveno update",
    onStopping: () => {
      if (ctx.interactive) ctx.err(`${t.status("info")} Stopping the update...\n`);
    },
    onSignal: (s) => {
      code = 128 + constants.signals[s];
    },
  });
  if (out.kind === "done") {
    ctx.out(`${t.status("ok")} Updated to ${latest}.\n`);
    return code === 1 ? 0 : code;
  }
  if (out.kind === "manual") {
    return fail(ctx, {
      what: "Conveno cannot tell how it was installed",
      detail: ["It did not update itself."],
      fix: `Run ${cmd(t, out.command)} yourself.`,
      exit: code,
      ref: "e_update",
    });
  }
  const again = cmd(t, "conveno update");
  const still =
    out.still !== undefined && out.still !== latest ? ` You're still on ${out.still}.` : "";
  return fail(ctx, {
    what: `Could not update to ${latest}.${still}`,
    detail: [out.reason],
    fix:
      out.command === ""
        ? `Run ${again} again later.`
        : out.still === undefined || out.command.startsWith("conveno ")
          ? `Run ${cmd(t, out.command)} yourself.`
          : `Fix that, then run ${again} again, or run ${cmd(t, out.command)} yourself.`,
    exit: code,
    ref: "e_update",
  });
}
