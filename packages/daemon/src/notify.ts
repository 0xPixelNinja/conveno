/**
 * Desktop notifications for the owner. The daemon calls `notify` when something new needs the
 * owner (a question to `you`, a permission request, a message to `you`). Notifications are batched
 * (at most one per window), carry only the sender's name and a short, redacted first line, and can
 * never block or crash the daemon: the OS command is spawned detached, with a short timeout, and
 * every failure is swallowed (logged once).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { notifyDesktopWanted } from "@conveno/core";
import { redact } from "@conveno/redact";

/** At most one notification per this long; what arrives in between is batched. */
export const NOTIFY_WINDOW_MS = 10_000;
/** The OS command is killed after this long. */
export const NOTIFY_TIMEOUT_MS = 5_000;
/** How much of the first line is shown. */
export const NOTIFY_TEXT_MAX = 80;

export const NOTIFY_TITLE = "Conveno";

export interface NotifyItem {
  /** Who is asking: a session name. */
  from: string;
  /** What they said or asked. Only a short redacted first line is used. */
  text: string;
  kind: "question" | "permission" | "message";
}

/** What the daemon sees. */
export interface Notifier {
  notify(item: NotifyItem): void;
  /** Cancel timers. */
  close(): void;
}

export const noopNotifier: Notifier = { notify() {}, close() {} };

export interface Command {
  cmd: string;
  args: string[];
}

/* ---------- text ---------- */

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what we strip.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/** One line, no control characters, trimmed. */
export function flatten(s: string): string {
  return s.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
}

function clip(s: string, max: number): string {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 3).join("")}...` : s;
}

/** The body for one item: "name asks: first line..." with secrets removed. */
export function bodyFor(item: NotifyItem): string {
  const verb = item.kind === "question" ? "asks" : item.kind === "permission" ? "wants to" : "says";
  const name = clip(flatten(redact(item.from)), 40) || "A session";
  const first = clip(flatten(redact(item.text)), NOTIFY_TEXT_MAX);
  return first
    ? `${name} ${verb}: ${first}`
    : `${name} ${verb === "wants to" ? "needs you" : verb}`;
}

/** The body for several things at once. */
export function batchBody(n: number): string {
  return `${n} things need you`;
}

/* ---------- per-platform commands (argv only, never a shell) ---------- */

/** Escape a string for an AppleScript string literal. */
export function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Escape text for XML content. */
export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The PowerShell script for a toast. Text is XML-escaped, then placed in a single-quoted string. */
export function toastScript(title: string, body: string): string {
  const xml = `<toast><visual><binding template="ToastGeneric"><text>${xmlEscape(title)}</text><text>${xmlEscape(body)}</text></binding></visual></toast>`;
  // PowerShell also ends a single-quoted string at the typographic quotes U+2018 to U+201B.
  const lit = `'${xml.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
    // An app id Windows already knows: an unregistered one such as 'Conveno' shows nothing.
    "$appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
    "$doc = New-Object Windows.Data.Xml.Dom.XmlDocument",
    `$doc.LoadXml(${lit})`,
    "$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)",
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)",
  ].join("\n");
}

/** The command that shows a notification on a platform. */
export function commandFor(platform: NodeJS.Platform, title: string, body: string): Command {
  const t = flatten(title);
  const b = flatten(body);
  if (platform === "darwin") {
    return {
      cmd: "osascript",
      args: [
        "-e",
        `display notification ${appleScriptString(b)} with title ${appleScriptString(t)}`,
      ],
    };
  }
  if (platform === "win32") {
    return {
      cmd: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        Buffer.from(toastScript(t, b), "utf16le").toString("base64"),
      ],
    };
  }
  // notify-send may render markup in the body, so the markup characters are escaped.
  return {
    cmd: "notify-send",
    args: ["--app-name=Conveno", "--", xmlEscape(t), xmlEscape(b)],
  };
}

/* ---------- the notifier ---------- */

export type Runner = (c: Command) => void;

export interface NotifierOptions {
  /** Path of settings.json, read on every notification so a change needs no restart. */
  settingsPath: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Replace the OS command (tests). */
  run?: Runner;
  now?: () => number;
  windowMs?: number;
  /** Called once, with a short reason, when a notification could not be shown. */
  onError?: (what: string, e: unknown) => void;
  /** Is a program on PATH. Default: look in the PATH folders. */
  onPath?: (cmd: string) => boolean;
}

function truthy(v: string | undefined): boolean {
  return v !== undefined && v !== "" && !["0", "false", "no", "off"].includes(v.toLowerCase());
}

function findOnPath(cmd: string, env: Record<string, string | undefined>): boolean {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir && existsSync(join(dir, cmd))) return true;
  }
  return false;
}

/**
 * Build the notifier the daemon uses. It stays quiet under CI and tests unless `run` is given,
 * when the owner turned it off, and on a Linux box with no display or no notify-send.
 */
export function createNotifier(opts: NotifierOptions): Notifier {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const now = opts.now ?? Date.now;
  const windowMs = opts.windowMs ?? NOTIFY_WINDOW_MS;
  const onPath = opts.onPath ?? ((c: string) => findOnPath(c, env));
  let reported = false;
  const fail = (what: string, e: unknown): void => {
    if (reported) return;
    reported = true;
    try {
      opts.onError?.(what, e);
    } catch {
      // Logging must not throw either.
    }
  };

  const available = (): boolean => {
    if (opts.run === undefined && (truthy(env.CI) || truthy(env.VITEST))) return false;
    if (platform === "linux") {
      if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
      if (!onPath("notify-send")) return false;
    }
    return true;
  };

  const spawnIt: Runner = (c) => {
    let child: ChildProcess;
    try {
      child = spawn(c.cmd, c.args, { detached: true, stdio: "ignore", windowsHide: true });
    } catch (e) {
      fail("could not start the notification command", e);
      return;
    }
    child.on("error", (e) => fail("the notification command failed", e));
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
    }, NOTIFY_TIMEOUT_MS);
    timer.unref();
    child.on("exit", () => clearTimeout(timer));
    child.unref();
  };
  const run = opts.run ?? spawnIt;

  let lastAt = Number.NEGATIVE_INFINITY;
  let pending: NotifyItem[] = [];
  let timer: NodeJS.Timeout | undefined;

  const show = (body: string): void => {
    lastAt = now();
    try {
      run(commandFor(platform, NOTIFY_TITLE, body));
    } catch (e) {
      fail("could not show a notification", e);
    }
  };

  const flush = (): void => {
    timer = undefined;
    const items = pending;
    pending = [];
    if (items.length === 0) return;
    // Setting and platform are checked when it is shown, so a late switch-off is honoured.
    if (!notifyDesktopWanted(opts.settingsPath, env) || !available()) return;
    show(items.length === 1 ? bodyFor(items[0] as NotifyItem) : batchBody(items.length));
  };

  return {
    notify(item) {
      try {
        if (!notifyDesktopWanted(opts.settingsPath, env) || !available()) return;
        const wait = lastAt + windowMs - now();
        if (wait <= 0 && pending.length === 0) {
          show(bodyFor(item));
          return;
        }
        pending.push(item);
        if (!timer) {
          timer = setTimeout(flush, Math.max(0, wait));
          timer.unref();
        }
      } catch (e) {
        fail("could not queue a notification", e);
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      pending = [];
    },
  };
}

/** The text of a message to the owner, for the notification line. */
export function ownerNoticeText(body: unknown): string {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.text === "string") return b.text;
  if (typeof b.question === "string") return b.question;
  if (typeof b.goal === "string") return b.goal;
  return "";
}
