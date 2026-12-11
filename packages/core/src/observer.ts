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

/** A window the CLI's server has loaded, seen before any message reaches it. */
export interface OpenedThread {
  /** The CLI's own id for the conversation (Codex: the thread id). */
  nativeId: string;
  /** The folder the window runs in. */
  cwd: string;
}

/** Where an observer reports. Every call is cheap and never throws back into the observer. */
export interface ObserverSink {
  /** A watched conversation's state: after each change, and once after (re)connecting. */
  thread(t: ObservedThread): void;
  /** A watched conversation is no longer known: unloaded, or the connection closed. */
  threadGone(nativeId: string): void;
  /**
   * A person's window is open on a conversation, even one with no turn yet. Sent after each
   * (re)connect for every loaded window, and when a new one starts. Ephemeral, helper and other
   * non-window conversations are never reported.
   */
  threadOpened(t: OpenedThread): void;
  /** A window's conversation was unloaded, or the connection to the server ended. */
  threadClosed(nativeId: string): void;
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
   * whenever the set may have changed (the same set again is a no-op). `online` is how many
   * sessions of this CLI are online, with or without an id, or offline while their host process
   * still runs: while there are any, an observer that
   * reports windows keeps its connection. Empty ids and no sessions: the observer may disconnect.
   */
  watch(nativeIds: readonly string[], ctx?: { online: number }): void;
  /** The last connect failed because the CLI's folder path is too long for a socket. */
  pathTooLong?(): boolean;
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
  /** The last turn was interrupted: the server holds queued input, so a turn is started directly. */
  interrupted?: boolean;
}

export type { WakeOutcome };
