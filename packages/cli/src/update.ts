// "Is there a newer Conveno, and how do I install it": the once-a-day check of npm, the install
// method, and the update command. No UI here. The check is one plain GET of the public package
// page, with no headers that identify anyone, and it never throws.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Env, readSettings } from "@conveno/core";
import { type InstallDeps, type InstallStep, runSteps } from "./installers.js";
import { PACKAGE_NAME, VERSION } from "./version.js";

export const registryUrl = (tag: "latest" | "next"): string =>
  `https://registry.npmjs.org/${PACKAGE_NAME.replace("/", "%2F")}/${tag}`;
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 4000;
const CACHE_FILE = "update-check.json";

/* ---------- versions ---------- */

interface Parsed {
  core: [number, number, number];
  pre: string[];
}

function parse(v: string): Parsed | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
  if (!m) return undefined;
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split(".") : [],
  };
}

/** True when `latest` is a newer version than `current`. A release is newer than its own rc. */
export function isNewer(latest: string, current: string): boolean {
  const a = parse(latest);
  const b = parse(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    const d = (a.core[i] as number) - (b.core[i] as number);
    if (d !== 0) return d > 0;
  }
  if (a.pre.length === 0) return b.pre.length > 0;
  if (b.pre.length === 0) return false;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return false;
    if (y === undefined) return true;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) > Number(y);
    if (nx !== ny) return ny;
    return x > y;
  }
  return false;
}

/* ---------- the check ---------- */

export interface CheckDeps {
  /** The settings file, or undefined when there is none to read (then nothing is cached). */
  settingsFile: string | undefined;
  env: Env;
  now(): number;
  /** Default: the global fetch. */
  fetch?: typeof fetch;
  /** The running version. Default: this build's. */
  current?: string;
}

/** Has the person turned the daily check off, with the environment or the settings. */
export function updateCheckOff(d: Pick<CheckDeps, "env" | "settingsFile">): boolean {
  const v = d.env.CONVENO_NO_UPDATE_CHECK;
  if (v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false") return true;
  return d.settingsFile !== undefined && readSettings(d.settingsFile).updateCheck === false;
}

interface Cache {
  checkedAt: number;
  latest: string;
}

function readCache(file: string | undefined): Cache | undefined {
  if (!file) return undefined;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<Cache>;
    if (typeof v.checkedAt === "number" && typeof v.latest === "string" && parse(v.latest)) {
      return { checkedAt: v.checkedAt, latest: v.latest };
    }
  } catch {
    // No cache yet, or one we cannot read.
  }
  return undefined;
}

/**
 * The newest version npm lists, or undefined when it cannot be known. At most one request a day
 * (the answer is cached in the data folder). Silent on every error. `force` skips the cache and
 * the off switch, for when the person asked.
 */
export async function latestVersion(
  d: CheckDeps,
  opts: { force?: boolean } = {},
): Promise<string | undefined> {
  try {
    if (!opts.force && updateCheckOff(d)) return undefined;
    const file = d.settingsFile ? join(dirname(d.settingsFile), CACHE_FILE) : undefined;
    const cached = readCache(file);
    if (!opts.force && cached && d.now() - cached.checkedAt < CHECK_EVERY_MS) return cached.latest;
    const ask = async (tag: "latest" | "next"): Promise<string | undefined> => {
      const res = await (d.fetch ?? fetch)(registryUrl(tag), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { version?: unknown };
      return typeof body.version === "string" && parse(body.version) ? body.version : undefined;
    };
    // A test build (a version with a dash) also follows the test channel, so it is offered the
    // next test build or the release, whichever is newer.
    const found = [
      await ask("latest"),
      ...((d.current ?? VERSION).includes("-") ? [await ask("next")] : []),
    ];
    const latest = found
      .filter((v): v is string => v !== undefined)
      .reduce<string | undefined>((a, v) => (a === undefined || isNewer(v, a) ? v : a), undefined);
    if (!latest) return cached?.latest;
    if (file) {
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, `${JSON.stringify({ checkedAt: d.now(), latest })}\n`, { mode: 0o600 });
      } catch {
        // A cache that cannot be written only means another request tomorrow.
      }
    }
    return latest;
  } catch {
    return undefined;
  }
}

/* ---------- the install method ---------- */

type Installer = "npm" | "pnpm" | "yarn" | "bun";

/**
 * How this Conveno was installed, from where its script lives (links already resolved). Only a
 * global install by one of the four is recognised; anything else (npx, a project folder, a
 * checkout) is unknown, and the person is shown the command instead.
 */
export function detectInstaller(scriptPath: string | undefined): Installer | undefined {
  if (!scriptPath) return undefined;
  const p = `${scriptPath.replace(/\\/g, "/").toLowerCase()}`;
  if (!p.includes("/node_modules/@conveno/cli")) return undefined;
  if (p.includes("/_npx/")) return undefined;
  if (p.includes("/.bun/")) return "bun";
  if (p.includes("/pnpm/")) return "pnpm";
  if (p.includes("/.yarn/") || p.includes("/yarn/")) return "yarn";
  if (
    p.includes("/lib/node_modules/@conveno/cli") ||
    p.includes("/npm/node_modules/@conveno/cli")
  ) {
    return "npm";
  }
  return undefined;
}

/**
 * The global install of exactly this version with this package manager. npm is told to ask the
 * registry again, as its cached list of versions can be too old to have it.
 */
export function updateStep(installer: Installer, platform: string, version: string): InstallStep {
  const cmd = platform === "win32" && installer !== "bun" ? ".cmd" : "";
  const spec = `${PACKAGE_NAME}@${version}`;
  const args =
    installer === "npm"
      ? ["install", "-g", "--prefer-online", spec]
      : installer === "yarn"
        ? ["global", "add", spec]
        : ["add", "-g", spec];
  return { file: `${installer}${cmd}`, args, display: `${installer} ${args.join(" ")}` };
}

/** The command to show when the install method is not known. */
export const manualCommand = (version: string): string =>
  updateStep("npm", "linux", version).display;

export function packageDir(scriptPath: string): string | undefined {
  const at = scriptPath.replace(/\\/g, "/").indexOf("/node_modules/");
  if (at < 0) return undefined;
  return join(scriptPath.slice(0, at), "node_modules", ...PACKAGE_NAME.split("/"));
}

function installedVersion(dir: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown })
      .version;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

export type UpdateOutcome =
  | { kind: "done"; note?: string }
  | { kind: "failed"; reason: string; command: string }
  | { kind: "manual"; command: string };

export interface UpdateRun {
  /** The real path of this Conveno's script. */
  scriptPath: string | undefined;
  version: string;
  install: InstallDeps;
  /** How the person tries again, shown when files are in use: "press u" or "run conveno update". */
  retry: string;
  onLine(line: string): void;
  /**
   * Stop Conveno's background service, as `conveno daemon stop` does, and keep it stopped until
   * `startService`. It keeps Conveno's files open, and on Windows the install cannot replace them
   * then.
   */
  stopService(): Promise<void>;
  /** Start the background service from this daemon script, and say which version it reports. */
  startService(daemonEntry: string): Promise<string | undefined>;
}

/** Windows would not let the install remove a file another process has open. */
const FILES_IN_USE = /\bE(?:PERM|BUSY)\b/;

/**
 * Install the announced Conveno with the package manager that installed this one, check the
 * installed files are that version, and start the background service from them.
 */
export async function runUpdate(r: UpdateRun): Promise<UpdateOutcome> {
  const installer = detectInstaller(r.scriptPath);
  const dir = r.scriptPath === undefined ? undefined : packageDir(r.scriptPath);
  if (!installer || !dir) return { kind: "manual", command: manualCommand(r.version) };
  const step = updateStep(installer, r.install.platform, r.version);
  // Best effort: if it does not stop, the install says so below.
  await r.stopService().catch(() => undefined);
  const res = await runSteps([step], r.install, r.onLine);
  if (!res.ok) {
    // The open AI tools' Conveno processes still hold files. Conveno leaves those tools alone.
    const reason =
      r.install.platform === "win32" && FILES_IN_USE.test(res.log)
        ? `Some files are in use. Close your AI tools, then ${r.retry} again.`
        : res.reason;
    return { kind: "failed", reason, command: step.display };
  }
  const installed = installedVersion(dir);
  if (installed !== r.version) {
    return {
      kind: "failed",
      reason: `${installer} installed ${installed ?? "no readable version"}, not ${r.version}.`,
      command: step.display,
    };
  }
  const entry = join(realpathSync(dir), "dist", "daemon.js");
  const start = () => r.startService(entry).catch(() => undefined);
  if ((await start()) === r.version) return { kind: "done" };
  await r.stopService().catch(() => undefined);
  const running = await start();
  if (running === r.version) return { kind: "done" };
  return {
    kind: "done",
    note:
      running === undefined
        ? "The background service did not start again. Open Conveno again to start it."
        : `The background service is still ${running}. Run conveno daemon stop, then open Conveno again.`,
  };
}
