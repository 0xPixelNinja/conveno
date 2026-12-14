import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dataPaths } from "@conveno/core";
import { type Ctx, connectOpts } from "./ctx.js";
import { releaseStopped, stopDaemonIfRunning } from "./daemon.js";
import { cmd, fail } from "./fmt.js";
import { realInstallDeps } from "./installers.js";
import { enableLoginStart, startViaServiceManager } from "./login-start.js";
import { settingsFile } from "./tools.js";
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

/**
 * Stop the service, install `version`, start the service again. `release` runs first, for a caller
 * that holds its own connection to the service: that connection would start it again at once.
 */
export async function installUpdate(
  ctx: Ctx,
  version: string,
  o: { retry: string; onLine?: (line: string) => void; release?: () => Promise<void> },
): Promise<UpdateOutcome> {
  const hold = dataPaths(ctx.platform, ctx.dataDir).uninstalled;
  let held = false;
  try {
    return await runUpdate({
      scriptPath: ctx.updater ? ctx.updater.scriptPath : realScript(),
      version,
      retry: o.retry,
      install: ctx.updater?.install ?? realInstallDeps(),
      onLine: o.onLine ?? (() => undefined),
      async stopService() {
        try {
          if (!held && !existsSync(hold)) {
            writeFileSync(hold, "", { mode: 0o600 });
            held = true;
          }
        } catch {}
        await o.release?.();
        await stopDaemonIfRunning({ ...ctx, out: () => undefined, err: () => undefined });
      },
      async startService(daemonEntry) {
        // An update starts Conveno again, also when it was stopped before: it restarts it today.
        await releaseStopped(ctx);
        // Point the login service at the new install, then let it start the daemon.
        const next = { ...ctx, daemonEntry };
        await enableLoginStart(next, { start: false });
        const managed = await startViaServiceManager(next);
        const c = await ctx.connect(connectOpts(next, managed !== "started"));
        const running = c.daemonVersion;
        await c.close().catch(() => undefined);
        return running;
      },
    });
  } finally {
    if (held) rmSync(hold, { force: true });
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
  ctx.out(`${t.status("info")} Updating Conveno ${VERSION} to ${latest}...\n`);
  const out = await installUpdate(ctx, latest, { retry: "run conveno update" });
  if (out.kind === "done") {
    ctx.out(`${t.status("ok")} Updated to ${latest}.\n`);
    if (out.note) ctx.out(`${t.status("info")} ${out.note}\n`);
    return 0;
  }
  if (out.kind === "manual") {
    return fail(ctx, {
      what: "Conveno cannot tell how it was installed",
      detail: ["It did not update itself."],
      fix: `Run ${cmd(t, out.command)} yourself.`,
      exit: 1,
      ref: "e_update",
    });
  }
  return fail(ctx, {
    what: `Could not update to ${latest}`,
    detail: [out.reason],
    fix: `Fix that, then run ${cmd(t, "conveno update")} again, or run ${cmd(t, out.command)} yourself.`,
    exit: 1,
    ref: "e_update",
  });
}
