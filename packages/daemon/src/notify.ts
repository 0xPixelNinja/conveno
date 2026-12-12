import { execFile } from "node:child_process";
import { planSpawn } from "@conveno/core";

// Title and body only ever travel as argv or environment values, never inside script text
// (AppleScript reads them from `argv`, PowerShell from env), so quotes and `$()` stay data.

export const NOTIFY_WINDOW_MS = 10 * 60_000;
export const NOTIFY_TIMEOUT_MS = 5_000;

const WINDOWS_APP_ID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$title = [Security.SecurityElement]::Escape($env:CONVENO_NOTIFY_TITLE)
$body = [Security.SecurityElement]::Escape($env:CONVENO_NOTIFY_BODY)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$title</text><text>$body</text></binding></visual></toast>")
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${WINDOWS_APP_ID}').Show($toast)
`;

export interface NotifyInput {
  title: string;
  body: string;
  key: string;
}

export interface NotifyRun {
  file: string;
  args: string[];
  env?: Record<string, string>;
  timeoutMs: number;
}

export type NotifySpawner = (run: NotifyRun) => void;

export interface NotifyDeps {
  platform?: NodeJS.Platform;
  spawner?: NotifySpawner;
  now?: () => number;
  windowMs?: number;
}

export function defaultNotifySpawner(run: NotifyRun): void {
  const plan = planSpawn(run.file, run.args);
  const child = execFile(
    plan.file,
    plan.args,
    {
      timeout: run.timeoutMs,
      windowsHide: true,
      env: run.env ? { ...process.env, ...run.env } : process.env,
      ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    },
    () => {},
  );
  child.on("error", () => {});
  child.unref();
}

export function notifyRun(
  platform: NodeJS.Platform,
  { title, body }: Pick<NotifyInput, "title" | "body">,
): NotifyRun | undefined {
  const timeoutMs = NOTIFY_TIMEOUT_MS;
  if (platform === "linux") {
    return { file: "notify-send", args: ["--", title, body], timeoutMs };
  }
  if (platform === "darwin") {
    return {
      file: "osascript",
      args: [
        "-e",
        "on run argv",
        "-e",
        "display notification (item 2 of argv) with title (item 1 of argv)",
        "-e",
        "end run",
        "--",
        title,
        body,
      ],
      timeoutMs,
    };
  }
  if (platform === "win32") {
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64"),
      ],
      env: { CONVENO_NOTIFY_TITLE: title, CONVENO_NOTIFY_BODY: body },
      timeoutMs,
    };
  }
  return undefined;
}

export function createNotifier(deps: NotifyDeps = {}): (input: NotifyInput) => void {
  const platform = deps.platform ?? process.platform;
  const spawner = deps.spawner ?? defaultNotifySpawner;
  const now = deps.now ?? Date.now;
  const windowMs = deps.windowMs ?? NOTIFY_WINDOW_MS;
  const last = new Map<string, number>();
  return (input) => {
    try {
      const run = notifyRun(platform, input);
      if (!run) return;
      const t = now();
      const prev = last.get(input.key);
      if (prev !== undefined && t - prev < windowMs) return;
      last.set(input.key, t);
      spawner(run);
    } catch {}
  };
}

export const notify = createNotifier();
