import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, win32 } from "node:path";
import { type Env, planSpawn, type SpawnPlan } from "./win-spawn.js";

/**
 * Files only the current user may read: account tokens, device keys, the daemon token. POSIX
 * gets mode 0600; Windows ignores the mode, so there the file gets a user-only ACL from icacls.
 */

/**
 * The icacls command that leaves only the current user with access to `path`: inherited entries
 * removed (`/inheritance:r`), full control granted to the user, replacing any earlier grant
 * (`/grant:r`). For a directory, `inherit` makes the grant apply to files and folders created in
 * it (`(OI)(CI)`), so they are user-only from the moment they exist.
 * See https://learn.microsoft.com/windows-server/administration/windows-commands/icacls.
 * icacls is run from System32 by absolute path, never looked up on PATH.
 */
export function userOnlyAclPlan(
  path: string,
  env: Env,
  user: string,
  isFile?: (p: string) => boolean,
  inherit = false,
): SpawnPlan {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  const icacls = win32.join(systemRoot, "System32", "icacls.exe");
  const domain = env.USERDOMAIN;
  const principal = domain ? `${domain}\\${user}` : user;
  const grant = `${principal}:${inherit ? "(OI)(CI)" : ""}F`;
  return planSpawn(icacls, [path, "/inheritance:r", "/grant:r", grant], {
    platform: "win32",
    env,
    ...(isFile ? { isFile } : {}),
  });
}

/** Runs a planned command and waits for it. Tests pass a fake. */
export type RunPlan = (plan: SpawnPlan) => void;

const runPlan: RunPlan = (plan) => {
  execFileSync(plan.file, plan.args, {
    stdio: "ignore",
    windowsHide: true,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });
};

/**
 * Make a file readable by the current user only: mode 0600 on POSIX, a user-only ACL on Windows
 * (where the mode is ignored). A directory gets 0700, or an ACL its new entries inherit.
 */
export function restrictToUser(
  path: string,
  platform: string = process.platform,
  directory = false,
  run: RunPlan = runPlan,
  sid: () => string | undefined = currentUserSid,
): void {
  if (platform !== "win32") {
    chmodSync(path, directory ? 0o700 : 0o600);
    return;
  }
  // USERDOMAIN is not always the account's domain (over OpenSSH it reads WORKGROUP for a local
  // account, and icacls then fails), so grant by SID. Without one, try the plain user name.
  const id = sid();
  const env = { ...process.env, USERDOMAIN: undefined };
  const principals = id ? [`*${id}`, userInfo().username] : [userInfo().username];
  for (const principal of principals) {
    try {
      run(userOnlyAclPlan(path, env, principal, undefined, directory));
      return;
    } catch {
      // Try the next principal.
    }
  }
  // Every grant failed. The file keeps the ACL it inherits from the user's profile folder (the
  // user, SYSTEM and Administrators), which is still closed to other users: better than failing.
}

let sidCache: string | undefined | null = null;

/** The current user's SID from `whoami /user`, or undefined. Read once per process. */
export function currentUserSid(): string | undefined {
  if (sidCache !== null) return sidCache;
  sidCache = undefined;
  try {
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
    const out = execFileSync(
      win32.join(systemRoot, "System32", "whoami.exe"),
      ["/user", "/fo", "csv", "/nh"],
      { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    );
    sidCache = /"(S-1-[0-9-]+)"/.exec(out)?.[1];
  } catch {
    // No whoami: fall back to the user name.
  }
  return sidCache;
}

export interface PrivateFileOptions {
  platform?: string;
  /** Restricts a file to the current user. Defaults to {@link restrictToUser}. Tests pass a fake. */
  restrict?: (path: string) => void;
}

const tmpName = (path: string): string =>
  `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;

const busy = (e: unknown): boolean => {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
};

/**
 * Write `body` to `path`, readable by this user only. The file is written next to its final
 * place, restricted, then renamed over it, so a reader never sees a half-written file or one with
 * looser permissions (a rename on one volume keeps the ACL). On Windows the temporary file is
 * restricted while still empty, before the secret is written into it.
 */
export async function writePrivateFile(
  path: string,
  body: string,
  o: PrivateFileOptions = {},
): Promise<void> {
  const platform = o.platform ?? process.platform;
  const restrict = o.restrict ?? ((f: string) => restrictToUser(f, platform));
  await mkdir(dirname(path), { recursive: true });
  const tmp = tmpName(path);
  try {
    if (platform === "win32") {
      await writeFile(tmp, "", { flag: "wx" });
      restrict(tmp);
      await writeFile(tmp, body);
    } else {
      await writeFile(tmp, body, { mode: 0o600, flag: "wx" });
      // writeFile's mode is masked by the umask: set it again.
      restrict(tmp);
    }
    // A virus scanner on Windows often holds a file that was just written: retry a few times.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tmp, path);
        break;
      } catch (e) {
        if (platform !== "win32" || attempt >= 20 || !busy(e)) throw e;
        await new Promise((r) => setTimeout(r, Math.min(25 * (attempt + 1), 200)));
      }
    }
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** {@link writePrivateFile}, synchronously. */
export function writePrivateFileSync(path: string, body: string, o: PrivateFileOptions = {}): void {
  const platform = o.platform ?? process.platform;
  const restrict = o.restrict ?? ((f: string) => restrictToUser(f, platform));
  mkdirSync(dirname(path), { recursive: true });
  const tmp = tmpName(path);
  try {
    if (platform === "win32") {
      writeFileSync(tmp, "", { flag: "wx" });
      restrict(tmp);
      writeFileSync(tmp, body);
    } else {
      writeFileSync(tmp, body, { mode: 0o600, flag: "wx" });
      restrict(tmp);
    }
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(tmp, path);
        break;
      } catch (e) {
        if (platform !== "win32" || attempt >= 20 || !busy(e)) throw e;
        Atomics.wait(wait, 0, 0, Math.min(25 * (attempt + 1), 200));
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}
