// "Is there a newer Conveno, and how do I install it": the once-a-day check of npm, the install
// method, and the update command. No UI here. The check is one plain GET of the public package
// page, with no headers that identify anyone, and it never throws.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { type Env, readSettings } from "@conveno/core";
import { capture, type InstallDeps, type InstallStep, runSteps } from "./installers.js";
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

type Channel = "latest" | "next";

interface Cache {
  checkedAt: number;
  latest: string;
  /** What was asked. An answer for other channels is no answer: it may be a test build. */
  channels: Channel[];
}

function readCache(file: string | undefined, channels: Channel[]): Cache | undefined {
  if (!file) return undefined;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<Cache>;
    if (
      typeof v.checkedAt === "number" &&
      typeof v.latest === "string" &&
      parse(v.latest) &&
      Array.isArray(v.channels) &&
      v.channels.join() === channels.join()
    ) {
      return { checkedAt: v.checkedAt, latest: v.latest, channels };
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
    // A test build (a version with a dash) also follows the test channel, so it is offered the
    // next test build or the release, whichever is newer.
    const channels: Channel[] = (d.current ?? VERSION).includes("-")
      ? ["latest", "next"]
      : ["latest"];
    const cached = readCache(file, channels);
    if (!opts.force && cached && d.now() - cached.checkedAt < CHECK_EVERY_MS) return cached.latest;
    const ask = async (tag: Channel): Promise<string | undefined> => {
      const res = await (d.fetch ?? fetch)(registryUrl(tag), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { version?: unknown };
      return typeof body.version === "string" && parse(body.version) ? body.version : undefined;
    };
    const found: (string | undefined)[] = [];
    for (const c of channels) found.push(await ask(c));
    const latest = found
      .filter((v): v is string => v !== undefined)
      .reduce<string | undefined>((a, v) => (a === undefined || isNewer(v, a) ? v : a), undefined);
    if (!latest) return cached?.latest;
    if (file) {
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const cache: Cache = { checkedAt: d.now(), latest, channels };
        writeFileSync(file, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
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

/**
 * Where the global copy is now. pnpm keeps every version in a folder of its own, so it is asked;
 * for the others it stays where this one is.
 */
async function globalCopy(installer: Installer, dir: string, deps: InstallDeps): Promise<string> {
  if (installer !== "pnpm") return dir;
  const out = await capture(
    pnpmCommand(deps.platform),
    ["list", "-g", "--json", "--depth", "0"],
    deps,
  );
  try {
    // Warnings can come before or after the JSON.
    const text = /^\[\s*$[\s\S]*?^\]\s*$/m.exec(out ?? "")?.[0] ?? "[]";
    for (const project of JSON.parse(text) as { dependencies?: Record<string, unknown> }[]) {
      const found = project.dependencies?.[PACKAGE_NAME] as { path?: unknown } | undefined;
      if (typeof found?.path === "string") return found.path;
    }
  } catch {
    // Not the answer we know: look where this copy is.
  }
  return dir;
}

const pnpmCommand = (platform: string): string => (platform === "win32" ? "pnpm.cmd" : "pnpm");

/** The folders the install changes. */
async function globalFolders(
  installer: Installer,
  dir: string,
  deps: InstallDeps,
): Promise<string[]> {
  if (installer !== "pnpm") return [dirname(dirname(dir)), dirname(dir), dir];
  const root = (await capture(pnpmCommand(deps.platform), ["root", "-g"], deps))
    ?.split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .at(-1);
  return root ? [root] : [];
}

/** Can this user add files to `dir`? A folder that is not there yet is the install's to make. */
export function canWrite(dir: string): boolean {
  try {
    // Made and removed at once: the permission bits do not say this on Windows.
    rmdirSync(mkdtempSync(join(dir, ".conveno-")));
    return true;
  } catch (e) {
    return !["EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException).code ?? "");
  }
}

/** A copy on disk as it was found: its version, and how many files it has. */
interface Found {
  version: string;
  files: number;
}

function lookAt(dir: string): Found | undefined {
  const version = installedVersion(dir);
  if (version === undefined) return undefined;
  try {
    return { version, files: readdirSync(dir, { recursive: true }).length };
  } catch {
    return undefined;
  }
}

/** Windows can hold a file for a moment after the process that used it ended. */
async function move(from: string, to: string): Promise<void> {
  for (let left = 10; ; left--) {
    try {
      return renameSync(from, to);
    } catch (e) {
      const busy = ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "");
      if (!busy || left === 0) throw e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

const asideOf = (dir: string): string[] =>
  readdirSync(dirname(dir))
    .filter((n) => n.startsWith(`.${basename(dir)}-`))
    .map((n) => join(dirname(dir), n));

const binOf = (dir: string): string => {
  const above = dirname(dirname(dirname(dir)));
  return basename(above) === "lib" ? join(dirname(above), "bin") : above;
};

/** npm adds the command last, once every file is in place. */
const hasCommand = (dir: string, platform: string): boolean =>
  existsSync(join(binOf(dir), platform === "win32" ? "conveno.cmd" : "conveno"));

/** The commands npm moved aside, and what they were called. */
const commandsAside = (dir: string): { path: string; command: string }[] =>
  readdirSync(binOf(dir)).flatMap((n) => {
    const name = /^\.(conveno(?:\.cmd|\.ps1)?)-[^.]+$/.exec(n)?.[1];
    return name ? [{ path: join(binOf(dir), n), command: join(binOf(dir), name) }] : [];
  });

/** What an install left aside. npm uses the same names again and would mix old and new. */
function clearAside(dir: string): void {
  try {
    for (const d of asideOf(dir)) rmSync(d, { recursive: true, force: true });
    for (const c of commandsAside(dir)) rmSync(c.path, { force: true });
  } catch {
    // Still in use: a mixed copy has another number of files, and is not put back.
  }
}

/**
 * npm moves the old copy and its commands aside (`.cli-<hash>`, `.conveno-<hash>`) while it
 * downloads. Cut off then, it leaves them there: put them back, with no network needed. Only a
 * copy that is still what `was` says: npm copies file by file when Windows will not move a folder.
 */
async function putBackMovedAside(dir: string, was: Found): Promise<void> {
  try {
    const whole = (d: string): boolean => {
      const found = lookAt(d);
      return found?.version === was.version && found.files === was.files;
    };
    let half: string | undefined;
    if (!whole(dir)) {
      const aside = asideOf(dir).find(whole);
      if (!aside) return;
      if (existsSync(dir)) {
        half = join(dirname(dir), `.${basename(dir)}-unfinished`);
        await move(dir, half);
      }
      await move(aside, dir);
    }
    for (const { path, command } of commandsAside(dir)) {
      rmSync(command, { force: true });
      await move(path, command);
    }
    // Last: it takes seconds, and a closed Windows terminal leaves only a few.
    if (half) rmSync(half, { recursive: true, force: true });
  } catch {
    // The install of the old version that comes next says what is wrong.
  }
}

export type UpdateOutcome =
  | { kind: "done" }
  | {
      kind: "failed";
      reason: string;
      /** What to run by hand. Empty when there is nothing to run. */
      command: string;
      /** The version that is installed and left in place. Unset when it could not be put back. */
      still?: string;
    }
  | { kind: "manual"; command: string };

export interface UpdateRun {
  /** The real path of this Conveno's script. */
  scriptPath: string | undefined;
  version: string;
  /** The version to go back to when the files on disk do not say. */
  current: string;
  install: InstallDeps;
  /** How the person tries again, shown when files are in use: "press u" or "run conveno update". */
  retry: string;
  /** The person had stopped Conveno before the update: a failed one leaves it stopped. */
  wasStopped: boolean;
  /** Stops the install. What is on disk is started all the same. */
  signal?: AbortSignal;
  onLine(line: string): void;
  /**
   * Stop Conveno's background service, as `conveno daemon stop` does, and keep it stopped until
   * `startService`. It keeps Conveno's files open, and on Windows the install cannot replace them
   * then.
   */
  stopService(): Promise<void>;
  /** Start the background service from this daemon script, and say which version it reports. */
  startService(daemonEntry: string): Promise<string | undefined>;
  /** Default: `canWrite`. For tests. */
  canWrite?(dir: string): boolean;
}

/** Windows would not let the install remove a file another process has open. */
const FILES_IN_USE = /\bE(?:PERM|BUSY)\b/;

const START = "conveno daemon start";

/**
 * Install the announced Conveno with the package manager that installed this one, and check that
 * its background service runs. Anything less ends as a failure, with the service started again from
 * the copy on disk, or from the version before when the new one does not run.
 */
export async function runUpdate(r: UpdateRun): Promise<UpdateOutcome> {
  const installer = detectInstaller(r.scriptPath);
  const dir = r.scriptPath === undefined ? undefined : packageDir(r.scriptPath);
  if (!installer || !dir) return { kind: "manual", command: manualCommand(r.version) };
  const stepTo = (version: string) => updateStep(installer, r.install.platform, version);
  const step = stepTo(r.version);

  /** The copy on disk, when it is whole. */
  const onDisk = async (): Promise<{ version: string; entry: string } | undefined> => {
    const at = await globalCopy(installer, dir, r.install);
    const version = installedVersion(at);
    if (version === undefined) return undefined;
    const entry = join(realpathSync(at), "dist", "daemon.js");
    return existsSync(entry) ? { version, entry } : undefined;
  };
  /** Start that copy, twice if needed: an old AI window can have started its own version first. */
  const start = async (copy: { version: string; entry: string }): Promise<boolean> => {
    const once = () => r.startService(copy.entry).catch(() => undefined);
    if ((await once()) === copy.version) return true;
    await r.stopService().catch(() => undefined);
    return (await once()) === copy.version;
  };

  const before = await onDisk();
  const was = before && lookAt(await globalCopy(installer, dir, r.install));
  // The files can be newer than the app that is open.
  const previous = before && before.version !== r.version ? before.version : r.current;

  const locked = (await globalFolders(installer, dir, r.install)).find(
    (d) => !(r.canWrite ?? canWrite)(d),
  );
  if (locked !== undefined) {
    return {
      kind: "failed",
      reason: `Conveno cannot write to ${locked}. Nothing was changed.`,
      command: step.display,
      still: previous,
    };
  }

  /** Put `previous` back and start it. */
  const goBack = async (why: string, then: string): Promise<UpdateOutcome> => {
    await r.stopService().catch(() => undefined);
    const back = stepTo(previous);
    const command = back.display;
    // npm has this version in its cache. Without a network it would keep asking for 10 minutes.
    const args = back.args.flatMap((a) =>
      a === "--prefer-online" ? ["--prefer-offline", "--fetch-retries=1"] : [a],
    );
    const res = await runSteps([{ ...back, args }], r.install, r.onLine);
    const copy = await onDisk();
    if (!res.ok || copy?.version !== previous) {
      return { kind: "failed", reason: `${why} Putting ${previous} back failed too.`, command };
    }
    return settle(why, then, copy);
  };
  /** Report the failure, with `copy` running again unless the person had stopped Conveno. */
  const settle = async (
    reason: string,
    command: string,
    copy: { version: string; entry: string },
  ): Promise<UpdateOutcome> => {
    const still = copy.version;
    if (r.wasStopped || (await start(copy))) return { kind: "failed", reason, command, still };
    return {
      kind: "failed",
      reason: `${reason} The background service did not start again.`,
      command: START,
      still,
    };
  };
  /**
   * A cut off install can leave the new copy with its first files in place and thousands missing.
   * So only the copy from before is trusted, or a new npm copy that has its command.
   */
  const giveUp = async (reason: string, command = step.display): Promise<UpdateOutcome> => {
    const fresh = await onDisk();
    if (
      installer === "npm" &&
      was?.version !== r.version &&
      fresh?.version === r.version &&
      hasCommand(dir, r.install.platform) &&
      (await start(fresh))
    ) {
      clearAside(dir);
      return { kind: "done" };
    }
    if (was && installer === "npm") await putBackMovedAside(dir, was);
    const at = await globalCopy(installer, dir, r.install);
    const found = lookAt(at);
    const copy = await onDisk();
    return copy && was && found?.version === was.version && found.files === was.files
      ? settle(reason, command, copy)
      : goBack(reason, command);
  };

  // Best effort: if it does not stop, the install says so below.
  await r.stopService().catch(() => undefined);
  if (was && installer === "npm") clearAside(dir);
  const res = await runSteps([step], r.install, r.onLine, r.signal);
  if (!res.ok) {
    if (r.signal?.aborted) return giveUp("The update was stopped before it finished.", "");
    // The open AI tools' Conveno processes still hold files. Conveno leaves those tools alone.
    return giveUp(
      r.install.platform === "win32" && FILES_IN_USE.test(res.log)
        ? `Some files are in use. Close your AI tools, then ${r.retry} again.`
        : res.reason,
    );
  }
  const copy = await onDisk();
  if (copy?.version !== r.version) {
    return giveUp(
      `${installer} installed ${copy?.version ?? "no readable version"}, not ${r.version}.`,
    );
  }
  if (await start(copy)) return { kind: "done" };
  return goBack(`${r.version} was installed, but its background service did not start.`, "");
}
