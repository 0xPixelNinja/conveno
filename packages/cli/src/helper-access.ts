// What background helpers may do: the words for it, and reading and saving the settings.
import {
  readSettings,
  WORKER_ACCESS,
  WORKER_ASK_TIMEOUT_CHOICES,
  WORKER_UNANSWERED,
  type WorkerAccess,
  type WorkerUnanswered,
  workerAccessOf,
  workerAskTimeoutOf,
  workerUnansweredOf,
  writeSettings,
} from "@conveno/core";
import type { Ctx } from "./ctx.js";
import { settingsFile } from "./tools.js";

export type { WorkerAccess, WorkerUnanswered };
export { WORKER_ACCESS, WORKER_ASK_TIMEOUT_CHOICES, WORKER_UNANSWERED };

export type WorkerAskTimeout = (typeof WORKER_ASK_TIMEOUT_CHOICES)[number];

/** "1 min", "2 min", "5 min". `0` is no time limit. */
export const waitText = (sec: number): string =>
  sec === 0 ? "until you answer" : `${Math.round(sec / 60)} min`;

/** Plain words for each level. */
export const ACCESS_TEXT: Record<WorkerAccess, { label: string; hint: string }> = {
  research: { label: "Research", hint: "look things up; no edits, no commands" },
  read: { label: "Read only", hint: "read files, search, look things up on the web" },
  edit: { label: "Read and edit", hint: "also edit files; commands are asked" },
  full: { label: "Everything", hint: "anything, no questions" },
};

export const UNANSWERED_TEXT: Record<WorkerUnanswered, { label: string; hint: string }> = {
  deny: { label: "Deny it", hint: "the helper is told no" },
  allow: { label: "Allow it", hint: "the helper goes ahead" },
};

export interface WorkerAccessChoice {
  access: WorkerAccess;
  unanswered: WorkerUnanswered;
  /** Seconds a request waits for an answer. */
  waitSec: WorkerAskTimeout;
}

export const isWorkerAccess = (v: unknown): v is WorkerAccess =>
  (WORKER_ACCESS as readonly unknown[]).includes(v);

/** The saved choices, or the defaults. */
export function readWorkerAccess(ctx: Ctx): WorkerAccessChoice {
  const path = settingsFile(ctx);
  const s = path ? readSettings(path) : {};
  return {
    access: workerAccessOf(s),
    unanswered: workerUnansweredOf(s),
    waitSec: workerAskTimeoutOf(s) as WorkerAskTimeout,
  };
}

/** Save some or all. Does nothing when the settings path is not a real path (faked platform). */
export function saveWorkerAccess(ctx: Ctx, patch: Partial<WorkerAccessChoice>): void {
  const path = settingsFile(ctx);
  if (!path) return;
  writeSettings(path, {
    ...(patch.access ? { workerAccess: patch.access } : {}),
    ...(patch.unanswered ? { workerUnanswered: patch.unanswered } : {}),
    ...(patch.waitSec !== undefined ? { workerAskTimeoutSec: patch.waitSec } : {}),
  });
}

/** One quiet line for `conveno status` and `conveno doctor`. */
export function workerAccessLine(ctx: Ctx): string {
  const { access, unanswered, waitSec } = readWorkerAccess(ctx);
  if (access === "full") return "Helpers: everything, no questions";
  const then = unanswered === "allow" ? "allowed" : "denied";
  const waits =
    waitSec === 0
      ? "a question waits until you answer"
      : `a question waits ${waitText(waitSec)}, then it is ${then}`;
  return `Helpers: ${ACCESS_TEXT[access].label.toLowerCase()} · ${waits}`;
}
