import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CLI_KINDS, type CliKind } from "@conveno/protocol";
import { DEFAULT_WORKER_ACCESS, parseWorkerAccess, type WorkerAccess } from "./spawn/access.js";
import { parseWorkerModels, type WorkerModelChoice } from "./worker-models.js";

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
   * its first prompt. Default on; `false` arms it only after the first turn.
   */
  wakeBeforeFirstPrompt?: boolean;
  /**
   * What ACP workers may do. `read`: read and search files, list folders. `edit`: also edit files;
   * commands are asked. `full`: anything, no questions. Unset means `full`.
   */
  workerAccess?: WorkerAccess;
  /**
   * May the lead answer a background helper's permission requests (`answer_permission`)? Unset
   * means no: only the person answers, from Conveno's screen.
   */
  leadAnswersHelpers?: boolean;
  /** What happens to a worker's request nobody answered in time. Unset means `deny`. */
  workerUnanswered?: WorkerUnanswered;
  /**
   * How long a worker's request waits for an answer, in seconds. `0` waits until the person
   * answers (as long as the worker runs). Unset means 1800 (30 minutes).
   */
  workerAskTimeoutSec?: 60 | 120 | 300 | 900 | 1800 | 0;
  /**
   * Automatic turns a session may start in an hour (the daemon's wake limit). `0` is no limit.
   * Unset means 300. `CONVENO_AUTO_LIMIT` in the daemon's environment overrides it.
   */
  autoTurnsPerHour?: 100 | 300 | 1000 | 0;
  /**
   * Longest back-and-forth between sessions with nobody typing (hops). `0` is no limit. Unset
   * means 100. `CONVENO_AUTO_CHAIN` in the daemon's environment overrides it.
   */
  autoHops?: 50 | 100 | 300 | 0;
  /**
   * Default model and effort for background workers, per CLI, as the CLI's own names. A CLI or
   * field that is absent uses the CLI's own default. See worker-models.ts.
   */
  workerModels?: Partial<Record<CliKind, WorkerModelChoice>>;
  /**
   * Check npm once a day for a newer Conveno (a plain GET of the public package page, nothing about
   * you). `false` turns the check off. `CONVENO_NO_UPDATE_CHECK=1` does the same.
   */
  updateCheck?: boolean;
}

export const WORKER_UNANSWERED = ["deny", "allow"] as const;
export type WorkerUnanswered = (typeof WORKER_UNANSWERED)[number];

/** What workers may do, with the default when it was never chosen. */
export function workerAccessOf(s: Settings): WorkerAccess {
  return s.workerAccess ?? DEFAULT_WORKER_ACCESS;
}

/** What happens to an unanswered request, with the default when it was never chosen. */
export function workerUnansweredOf(s: Settings): WorkerUnanswered {
  return s.workerUnanswered ?? "deny";
}

/** `0`: no time limit, the request waits until the person answers. */
export const WORKER_ASK_TIMEOUT_CHOICES = [60, 120, 300, 900, 1800, 0] as const;
/** Long, so someone away from the screen still finds the question when they come back. */
export const DEFAULT_WORKER_ASK_TIMEOUT_SEC = 1800;

/** Seconds a worker waits for its spawner's answer. */
export const workerAskTimeoutOf = (s: Settings): number =>
  s.workerAskTimeoutSec ?? DEFAULT_WORKER_ASK_TIMEOUT_SEC;

/** Choices for automatic turns per hour. `0` is no limit. */
export const AUTO_TURNS_CHOICES = [100, 300, 1000, 0] as const;
/** Choices for the longest back-and-forth. `0` is no limit. */
export const AUTO_HOPS_CHOICES = [50, 100, 300, 0] as const;
export const DEFAULT_AUTO_TURNS_PER_HOUR = 300;
export const DEFAULT_AUTO_HOPS = 100;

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
      ...(typeof o.workerAccess === "string" && parseWorkerAccess(o.workerAccess)
        ? { workerAccess: parseWorkerAccess(o.workerAccess) as WorkerAccess }
        : {}),
      ...((WORKER_ASK_TIMEOUT_CHOICES as readonly unknown[]).includes(o.workerAskTimeoutSec)
        ? {
            workerAskTimeoutSec:
              o.workerAskTimeoutSec as (typeof WORKER_ASK_TIMEOUT_CHOICES)[number],
          }
        : {}),
      ...((AUTO_TURNS_CHOICES as readonly unknown[]).includes(o.autoTurnsPerHour)
        ? { autoTurnsPerHour: o.autoTurnsPerHour as (typeof AUTO_TURNS_CHOICES)[number] }
        : {}),
      ...((AUTO_HOPS_CHOICES as readonly unknown[]).includes(o.autoHops)
        ? { autoHops: o.autoHops as (typeof AUTO_HOPS_CHOICES)[number] }
        : {}),
      ...((WORKER_UNANSWERED as readonly unknown[]).includes(o.workerUnanswered)
        ? { workerUnanswered: o.workerUnanswered as WorkerUnanswered }
        : {}),
      ...(typeof o.updateCheck === "boolean" ? { updateCheck: o.updateCheck } : {}),
      ...(typeof o.leadAnswersHelpers === "boolean"
        ? { leadAnswersHelpers: o.leadAnswersHelpers }
        : {}),
      ...(Object.keys(parseWorkerModels(o.workerModels)).length > 0
        ? { workerModels: parseWorkerModels(o.workerModels) }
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
