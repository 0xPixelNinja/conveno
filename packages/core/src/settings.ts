import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CLI_KINDS, type CliKind } from "@conveno/protocol";

/**
 * Choices the user made, kept in `<data dir>/settings.json` (`dataPaths(...).settings`). A key
 * that is absent means the user was never asked.
 */
export interface Settings {
  /**
   * May ACP workers fetch the Codex and Claude adapters on demand with `npx -y <pkg>@<version>`.
   * Set by `conveno init`.
   */
  acpAdapterNpx?: boolean;
  /**
   * The CLI that should be the lead when it starts and nobody leads. Set by `conveno setup --lead`.
   */
  leadCli?: CliKind;
  /**
   * The AI tools the user chose in setup. Conveno acts on these and no others. Written only by the
   * setup (the app's onboarding or `conveno setup --cli`). Absent on installs from before the
   * choice was saved: the CLI then derives it from the tools that already have Conveno's setup.
   */
  tools?: CliKind[];
  /**
   * Claude Code only: arm the background listener when a window starts, so it can be woken before
   * its first prompt. Default off: the listener is armed after the first turn.
   */
  wakeBeforeFirstPrompt?: boolean;
  /**
   * What ACP workers may do. `read`: read and search files, list folders. `edit`: also edit files;
   * commands are asked. `full`: anything, no questions. Unset means `edit`.
   */
  workerAccess?: WorkerAccess;
  /** What happens to a worker's request nobody answered in time. Unset means `deny`. */
  workerUnanswered?: WorkerUnanswered;
  /** How long a worker's request waits for an answer, in seconds. Unset means 120. */
  workerAskTimeoutSec?: 60 | 120 | 300;
}

export const WORKER_ASK_TIMEOUTS = [60, 120, 300] as const;

export const WORKER_ACCESS = ["read", "edit", "full"] as const;
export type WorkerAccess = (typeof WORKER_ACCESS)[number];
export const WORKER_UNANSWERED = ["deny", "allow"] as const;
export type WorkerUnanswered = (typeof WORKER_UNANSWERED)[number];

/** What workers may do, with the default when it was never chosen. */
export function workerAccessOf(s: Settings): "read" | "edit" | "full" {
  return s.workerAccess ?? "edit";
}

/** Seconds a worker's request waits for an answer, with the default when it was never chosen. */
export function workerAskTimeoutOf(s: Settings): number {
  return s.workerAskTimeoutSec ?? 120;
}

/** What happens to an unanswered request, with the default when it was never chosen. */
export function workerUnansweredOf(s: Settings): "deny" | "allow" {
  return s.workerUnanswered ?? "deny";
}

/** A change to the settings. `null` removes the key. */
export type SettingsPatch = { [K in keyof Settings]?: Settings[K] | null };

/** Read the settings. A missing, unreadable or malformed file gives no settings. */
export function readSettings(path: string): Settings {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v !== "object" || v === null) return {};
    const o = v as Record<string, unknown>;
    return {
      ...(typeof o.acpAdapterNpx === "boolean" ? { acpAdapterNpx: o.acpAdapterNpx } : {}),
      ...(typeof o.leadCli === "string" && (CLI_KINDS as readonly string[]).includes(o.leadCli)
        ? { leadCli: o.leadCli as CliKind }
        : {}),
      ...(Array.isArray(o.tools)
        ? {
            tools: [
              ...new Set(
                o.tools.filter(
                  (t): t is CliKind =>
                    typeof t === "string" && (CLI_KINDS as readonly string[]).includes(t),
                ),
              ),
            ],
          }
        : {}),
      ...(typeof o.wakeBeforeFirstPrompt === "boolean"
        ? { wakeBeforeFirstPrompt: o.wakeBeforeFirstPrompt }
        : {}),
      ...((WORKER_ACCESS as readonly unknown[]).includes(o.workerAccess)
        ? { workerAccess: o.workerAccess as WorkerAccess }
        : {}),
      ...((WORKER_ASK_TIMEOUTS as readonly unknown[]).includes(o.workerAskTimeoutSec)
        ? { workerAskTimeoutSec: o.workerAskTimeoutSec as 60 | 120 | 300 }
        : {}),
      ...((WORKER_UNANSWERED as readonly unknown[]).includes(o.workerUnanswered)
        ? { workerUnanswered: o.workerUnanswered as WorkerUnanswered }
        : {}),
    };
  } catch {
    return {};
  }
}

/** Merge a change into the settings file, mode 0600. */
export function writeSettings(path: string, patch: SettingsPatch): void {
  let current: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      current = v as Record<string, unknown>;
    }
  } catch {
    // No file yet, or one we cannot read: start again.
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next: Record<string, unknown> = { ...current, ...patch };
  for (const [k, v] of Object.entries(next)) if (v === null) delete next[k];
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows has no POSIX modes.
  }
}
