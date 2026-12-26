import { posix, win32 } from "node:path";
import type { PathEnv } from "@conveno/protocol";

const pathApi = (platform: string) => (platform === "win32" ? win32 : posix);

/**
 * Conveno data directory. Pure: platform, environment and home directory are arguments.
 *
 * - linux and other posix: `$XDG_DATA_HOME/conveno` (absolute only), else `~/.local/share/conveno`
 * - darwin: `~/Library/Application Support/conveno`
 * - win32: `%LOCALAPPDATA%\conveno`, else `<home>\AppData\Local\conveno`
 */
export function dataDir(platform: string, env: PathEnv, homedir?: string): string {
  const p = pathApi(platform);
  const home = platform === "win32" ? (env.USERPROFILE ?? homedir) : env.HOME || homedir;
  if (platform === "win32") {
    const local = env.LOCALAPPDATA;
    if (local) return p.join(local, "conveno");
    if (!home) throw new Error("cannot determine LOCALAPPDATA or home directory for the data dir");
    return p.join(home, "AppData", "Local", "conveno");
  }
  if (platform === "darwin") {
    if (!home) throw new Error("cannot determine home directory for the data dir");
    return p.join(home, "Library", "Application Support", "conveno");
  }
  const xdg = env.XDG_DATA_HOME;
  if (xdg?.startsWith("/")) return p.join(xdg, "conveno");
  if (!home) throw new Error("cannot determine home directory for the data dir");
  return p.join(home, ".local", "share", "conveno");
}

/** Files and folders inside the data dir, joined with the platform's separator. */
export function dataPaths(platform: string, dir: string) {
  const p = pathApi(platform);
  return {
    dir,
    token: p.join(dir, "daemon.token"),
    database: p.join(dir, "conveno.db"),
    lock: p.join(dir, "daemon.lock"),
    /**
     * Left by `conveno uninstall` after it stops the daemon: a CLI window that is still open must
     * not start it again. Setup and the `conveno` commands remove it.
     */
    uninstalled: p.join(dir, "uninstalled"),
    /**
     * Left by `conveno daemon stop` and Stop in the app: nothing starts the daemon again (an AI
     * tool's MCP server, a CLI command) until the person starts it. `conveno daemon start` and the
     * app's Start remove it first, and the daemon removes it when it starts, so the next login
     * brings Conveno back.
     */
    stopped: p.join(dir, "stopped"),
    /**
     * There while an update replaces Conveno's files, with the updater's pid and start time:
     * nothing but the updater starts the daemon. Read it only through `isUpdating` (updating.ts),
     * which drops it once the updater has died. An MCP server from 0.2.10-rc.1 or older does not
     * know it and may start its own version during the install; the updater then stops that one
     * and starts the new one.
     */
    updating: p.join(dir, "updating"),
    backups: p.join(dir, "backups"),
    /** The CLI writes its error logs here, and the daemon writes `daemon.log`. */
    logs: p.join(dir, "logs"),
    daemonLog: p.join(dir, "logs", "daemon.log"),
    /** What the daemon printed to stdout and stderr, from the last time a client started it. */
    daemonStartLog: p.join(dir, "logs", "daemon-start.log"),
    manifest: p.join(dir, "install-manifest.json"),
    /** Conveno account tokens from `conveno login`, mode 0600. See account.ts. */
    account: p.join(dir, "account.json"),
    /** Choices the user made, such as whether ACP adapters may be fetched with npx. See settings.ts. */
    settings: p.join(dir, "settings.json"),
    /** The random secret behind the monthly usage id, mode 0600. See usage.ts. */
    usageId: p.join(dir, "usage-id"),
    /** The daemon's counters for the daily usage event. Only the daemon writes it. */
    usageState: p.join(dir, "usage-state.json"),
    /** Which error events the CLI sent today. Only the CLI writes it. See usage.ts. */
    usageErrors: p.join(dir, "usage-errors.json"),
    /** The last good copy of compat.json fetched from the public repo. See compat-source.ts. */
    compatCache: p.join(dir, "compat-cache.json"),
    /** The models and effort levels each CLI offered its last helper. See helper-models.ts. */
    workerModels: p.join(dir, "worker-models.json"),
    /** The relay client's device keys, mode 0600. See daemon/src/relay/state.ts. */
    relayIdentity: p.join(dir, "device-key.json"),
    /** The relay client's device list, device name and seen envelope ids, mode 0600. */
    relayDatabase: p.join(dir, "relay.db"),
  };
}
