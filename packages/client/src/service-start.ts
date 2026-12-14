import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Start the daemon through the login service (systemd user unit, launchd agent) when it is set up,
 * so the service manager owns the process and restarts it after a crash, and nobody spawns a second
 * copy. Used by `conveno daemon start` and by this package's auto-start.
 */

export const UNIT = "conveno.service";
export const LABEL = "com.conveno.daemon";

/** How long `startViaServiceManager` waits for the daemon to answer. Tests shorten it. */
export const startWait = { ms: 10_000, stepMs: 100 };

export interface ServiceStartEnv {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  uid?: number;
  exec(cmd: string, args: string[]): Promise<{ code: number; stdout: string }>;
  /** Does something answer the Conveno handshake on the socket? */
  answers(): Promise<boolean>;
  /** How long to wait for it to answer after the service manager started it. Default `startWait.ms`. */
  waitMs?: number;
}

/** Test runs set this, so nothing reaches the real systemd, launchd or registry. */
export const loginStartSkipped = (env: Record<string, string | undefined>): boolean =>
  env.CONVENO_NO_LOGIN_START === "1";

export const unitFile = (home: string, env: Record<string, string | undefined>): string =>
  join(
    env.XDG_CONFIG_HOME?.startsWith("/") ? env.XDG_CONFIG_HOME : join(home, ".config"),
    "systemd",
    "user",
    UNIT,
  );

export const plistFile = (home: string): string =>
  join(home, "Library", "LaunchAgents", `${LABEL}.plist`);

async function answersWithin(o: ServiceStartEnv, ms: number, stepMs: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await o.answers()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise<void>((r) => setTimeout(r, stepMs));
  }
}

/**
 * - "started": the daemon answers (it was already up, or the service manager brought it up).
 * - "unmanaged": no login service here (Windows, a test, no unit or plist). Nothing was touched.
 * - "failed": the service manager would not start it, or the daemon did not answer in time.
 * Callers spawn the daemon themselves only when the answer is not "started". Never throws.
 */
export async function startViaServiceManager(
  o: ServiceStartEnv,
): Promise<"started" | "unmanaged" | "failed"> {
  if (loginStartSkipped(o.env) || o.platform === "win32") return "unmanaged";
  try {
    const darwin = o.platform === "darwin";
    const file = darwin ? plistFile(o.home) : unitFile(o.home, o.env);
    if ((await readFile(file, "utf8").catch(() => null)) === null) return "unmanaged";
    // Something is already serving: starting a second copy would only make it exit.
    if (await o.answers()) return "started";
    if (darwin) {
      const uid = o.uid ?? process.getuid?.();
      const loaded = (await o.exec("launchctl", ["list", LABEL])).code === 0;
      if (loaded) {
        if (uid === undefined) return "failed";
        const r = await o.exec("launchctl", ["kickstart", `gui/${uid}/${LABEL}`]);
        if (r.code !== 0) return "failed";
      } else {
        const r = await o.exec("launchctl", ["load", "-w", file]);
        if (r.code !== 0) return "failed";
      }
    } else {
      if ((await o.exec("systemctl", ["--user", "is-enabled", UNIT])).code !== 0) {
        await o.exec("systemctl", ["--user", "enable", UNIT]);
      }
      const r = await o.exec("systemctl", ["--user", "start", UNIT]);
      if (r.code !== 0) return "failed";
    }
    return (await answersWithin(o, o.waitMs ?? startWait.ms, startWait.stepMs))
      ? "started"
      : "failed";
  } catch {
    return "failed";
  }
}
