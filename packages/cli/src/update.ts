// "Is there a newer Conveno, and how do I install it": the once-a-day check of npm, the install
// method, and the update command. No UI here. The check is one plain GET of the public package
// page, with no headers that identify anyone, and it never throws.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Env, readSettings } from "@conveno/core";
import { type InstallDeps, type InstallStep, runSteps } from "./installers.js";
import { PACKAGE_NAME } from "./version.js";

export const REGISTRY_URL = `https://registry.npmjs.org/${PACKAGE_NAME.replace("/", "%2F")}/latest`;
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
    const res = await (d.fetch ?? fetch)(REGISTRY_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) return cached?.latest;
    const body = (await res.json()) as { version?: unknown };
    const latest = typeof body.version === "string" ? body.version : undefined;
    if (!latest || !parse(latest)) return cached?.latest;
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

const SPEC = `${PACKAGE_NAME}@latest`;

/** The global install of the newest Conveno with this package manager. */
export function updateStep(installer: Installer, platform: string): InstallStep {
  const cmd = platform === "win32" && installer !== "bun" ? ".cmd" : "";
  const args =
    installer === "npm"
      ? ["install", "-g", SPEC]
      : installer === "yarn"
        ? ["global", "add", SPEC]
        : ["add", "-g", SPEC];
  return { file: `${installer}${cmd}`, args, display: `${installer} ${args.join(" ")}` };
}

/** The command to show when the install method is not known. */
export const MANUAL_COMMAND = updateStep("npm", "linux").display;

export type UpdateOutcome =
  | { kind: "done" }
  | { kind: "failed"; reason: string; command: string }
  | { kind: "manual"; command: string };

export interface UpdateRun {
  /** The real path of this Conveno's script. */
  scriptPath: string | undefined;
  install: InstallDeps;
  onLine(line: string): void;
  /**
   * Stop Conveno's background service, as `conveno daemon stop` does. It keeps Conveno's files
   * open, and on Windows the install cannot replace them then. The next use starts it again.
   */
  stopService(): Promise<void>;
}

/** Windows would not let the install remove a file another process has open. */
const FILES_IN_USE = /\bE(?:PERM|BUSY)\b/;

/** Install the newest Conveno with the package manager that installed this one. */
export async function runUpdate(r: UpdateRun): Promise<UpdateOutcome> {
  const installer = detectInstaller(r.scriptPath);
  if (!installer) return { kind: "manual", command: MANUAL_COMMAND };
  const step = updateStep(installer, r.install.platform);
  // Best effort: if it does not stop, the install says so below.
  await r.stopService().catch(() => undefined);
  const res = await runSteps([step], r.install, r.onLine);
  if (res.ok) return { kind: "done" };
  // The open AI tools' Conveno processes still hold files. Conveno leaves those tools alone.
  const reason =
    r.install.platform === "win32" && FILES_IN_USE.test(res.log)
      ? "Conveno's files are in use. Close your AI tools, then press u again."
      : res.reason;
  return { kind: "failed", reason, command: step.display };
}
