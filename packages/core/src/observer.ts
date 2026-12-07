// What a CLI's own background server tells the daemon about the CLI's conversations, for a CLI
// that has one (Codex: the app-server daemon's control socket). Read only: an observer never
// starts, resumes or answers anything in the CLI. The daemon passes one per CLI, like wakers.

import type { WakeOutcome } from "./waker.js";

/** One conversation as the CLI's server sees it. */
export interface ObservedThread {
  /** The CLI's own id for the conversation (Codex: the thread id, `Session.nativeId`). */
  nativeId: string;
  /** A turn is running. */
  active: boolean;
  /**
   * What the conversation waits on in the CLI's own window. Codex: the thread status flags
   * `waitingOnApproval` and `waitingOnUserInput`.
   */
  waitingOn: readonly ("approval" | "question")[];
}

/** Where an observer reports. Every call is cheap and never throws back into the observer. */
export interface ObserverSink {
  /** A watched conversation's state: after each change, and once after (re)connecting. */
  thread(t: ObservedThread): void;
  /** A watched conversation is no longer known: unloaded, or the connection closed. */
  threadGone(nativeId: string): void;
  /** The text of a wake (`DaemonWake` `wakeId`) reached the agent: a turn started with it. */
  wakeStarted(nativeId: string, wakeId: string): void;
  /** A line for the daemon log. */
  log(line: string): void;
}

export interface DaemonObserver {
  /** Called once when the daemon starts. */
  start(sink: ObserverSink): void;
  /**
   * The conversations the daemon wants watched: online sessions of this CLI with an id. Called
   * whenever the set may have changed (the same set again is a no-op). Empty: the observer may
   * disconnect.
   */
  watch(nativeIds: readonly string[]): void;
  /** Called once when the daemon stops. */
  stop(): Promise<void>;
}

/**
 * A daemon wake that an observer can confirm: the CLI is asked to tag the queued text with
 * `wakeId`, and the observer reports `wakeStarted` when a turn starts with it.
 */
export interface ConfirmableWake {
  nativeId: string;
  text: string;
  wakeId: string;
}

export type { WakeOutcome };
