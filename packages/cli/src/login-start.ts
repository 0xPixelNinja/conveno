import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  startViaServiceManager as clientStart,
  LABEL,
  loginStartSkipped,
  plistFile,
  startWait,
  UNIT,
  unitFile,
} from "@conveno/client";
import { type Ctx, connectOpts } from "./ctx.js";

/**
 * Start the background service when the person logs in, and bring it back after a crash.
 * - Linux: a systemd user unit that restarts on failure.
 * - macOS: a LaunchAgent that restarts on failure.
 * - Windows: a Run key that starts it at login. Windows has no restart-on-crash for this; the next
 *   AI tool or `conveno` command starts it again.
 * A clean exit (`conveno daemon stop`) is not a failure, so a stopped service stays stopped until
 * the next login. Never throws; with no path to run (a test, a checkout) it does nothing.
 */

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_NAME = "Conveno";

export interface LoginStartResult {
  ok: boolean;
  /** Why it was not set, in plain words. */
  why?: string;
}

const skipped = (ctx: Ctx): boolean => loginStartSkipped(ctx.env);

const unitPath = (ctx: Ctx): string => unitFile(ctx.home, ctx.env);

const plistPath = (ctx: Ctx): string => plistFile(ctx.home);

const systemdWord = (s: string): string =>
  `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", "$$$$")}"`;

const xml = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function unitText(node: string, entry: string, path: string | undefined): string {
  return [
    "[Unit]",
    "Description=Conveno background service",
    "StartLimitIntervalSec=300",
    "StartLimitBurst=10",
    "",
    "[Service]",
    `ExecStart=${systemdWord(node)} ${systemdWord(entry)}`,
    ...(path ? [`Environment=${systemdWord(`PATH=${path}`)}`] : []),
    "Restart=on-failure",
    "RestartSec=10",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function plistText(node: string, entry: string, path: string | undefined): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    `  <key>Label</key><string>${LABEL}</string>`,
    `  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(entry)}</string></array>`,
    ...(path
      ? [
          `  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>`,
        ]
      : []),
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
    "  <key>ThrottleInterval</key><integer>10</integer>",
    "  <key>ProcessType</key><string>Background</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

const same = async (file: string, text: string): Promise<boolean> =>
  (await readFile(file, "utf8").catch(() => null)) === text;

async function write(file: string, text: string): Promise<boolean> {
  if (await same(file, text)) return false;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return true;
}

/**
 * Set the service to start at login. Writes only what changed, so a repeat run starts nothing new.
 * `start: false` only registers it: the caller starts it through `startViaServiceManager`, so two
 * copies never race for the socket.
 */
export async function enableLoginStart(
  ctx: Ctx,
  opts: { start?: boolean } = {},
): Promise<LoginStartResult> {
  const start = opts.start !== false;
  if (skipped(ctx)) return { ok: true };
  try {
    const node = ctx.spawnRunner?.[0] ?? "node";
    if (ctx.platform === "win32") {
      const bin = ctx.spawnRunner?.[1];
      if (!bin) return { ok: true };
      const value = `"${node}" "${bin}" daemon start`;
      const r = await ctx.exec("reg", [
        "add",
        RUN_KEY,
        "/v",
        RUN_NAME,
        "/t",
        "REG_SZ",
        "/d",
        value,
        "/f",
      ]);
      return r.code === 0 ? { ok: true } : { ok: false, why: "Windows did not accept the entry" };
    }
    const entry = ctx.daemonEntry;
    if (!entry) return { ok: true };
    if (ctx.platform === "darwin") {
      const file = plistPath(ctx);
      const changed = await write(file, plistText(node, entry, ctx.env.PATH));
      if (changed) {
        await ctx.exec("launchctl", ["unload", file]);
        if (start) {
          const r = await ctx.exec("launchctl", ["load", "-w", file]);
          if (r.code !== 0) return { ok: false, why: "launchctl did not load it" };
        }
      }
      return { ok: true };
    }
    const file = unitPath(ctx);
    const changed = await write(file, unitText(node, entry, ctx.env.PATH));
    if (changed) {
      await ctx.exec("systemctl", ["--user", "daemon-reload"]);
      const r = await ctx.exec("systemctl", [
        "--user",
        "enable",
        ...(start ? ["--now"] : []),
        UNIT,
      ]);
      if (r.code !== 0) {
        await rm(file, { force: true });
        return { ok: false, why: "systemd is not available for this user" };
      }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Does the service start at login? Read-only, never throws. Linux: the systemd user unit is there
 * and enabled. macOS: the LaunchAgent file is there. Windows: the Run key has the entry.
 */
export async function loginStartEnabled(ctx: Ctx): Promise<boolean> {
  if (skipped(ctx)) return false;
  try {
    if (ctx.platform === "win32") {
      return (await ctx.exec("reg", ["query", RUN_KEY, "/v", RUN_NAME])).code === 0;
    }
    if (ctx.platform === "darwin") {
      return (await readFile(plistPath(ctx), "utf8").catch(() => null)) !== null;
    }
    if ((await readFile(unitPath(ctx), "utf8").catch(() => null)) === null) return false;
    return (await ctx.exec("systemctl", ["--user", "is-enabled", UNIT])).code === 0;
  } catch {
    return false;
  }
}

/** Remove the login start. Used by `conveno uninstall`. */
export async function disableLoginStart(ctx: Ctx): Promise<void> {
  if (skipped(ctx)) return;
  try {
    if (ctx.platform === "win32") {
      await ctx.exec("reg", ["delete", RUN_KEY, "/v", RUN_NAME, "/f"]);
    } else if (ctx.platform === "darwin") {
      const file = plistPath(ctx);
      await ctx.exec("launchctl", ["unload", file]);
      await rm(file, { force: true });
    } else {
      const file = unitPath(ctx);
      await ctx.exec("systemctl", ["--user", "disable", UNIT]);
      await rm(file, { force: true });
      await ctx.exec("systemctl", ["--user", "daemon-reload"]);
    }
  } catch {
    // Nothing was set, or it is already gone.
  }
}

export { startWait };

/** Does something answer the Conveno handshake on the socket? */
async function answers(ctx: Ctx): Promise<boolean> {
  try {
    const c = await ctx.connect(connectOpts(ctx, false));
    await c.close().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/**
 * Start the daemon through the login service (systemd or launchd) when it is set up. The work is
 * in `@conveno/client`, which MCP servers use too; this wraps it for a CLI context.
 * Callers connect with auto-start only when the answer is not "started". Never throws.
 */
export const startViaServiceManager = (ctx: Ctx): Promise<"started" | "unmanaged" | "failed"> =>
  clientStart({
    platform: ctx.platform,
    home: ctx.home,
    env: ctx.env,
    ...(ctx.uid !== undefined ? { uid: ctx.uid } : {}),
    exec: ctx.exec,
    answers: () => answers(ctx),
  });
