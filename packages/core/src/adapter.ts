import type { CliKind } from "@conveno/protocol";
import type { ConvenoClient } from "./client.js";
import type { TranscriptReader } from "./transcript.js";

/** The part of a CLI's setup a change belongs to. */
export type ConfigComponent = "mcp" | "hooks";

export interface ConfigChange {
  /** Which part of the setup this change adds or fixes. `conveno doctor` reads it. */
  component: ConfigComponent;
  /**
   * `add` when nothing of that part is set up yet. `update` when Conveno's entry exists but is out
   * of date, such as an upgrade that adds a setting or a moved `conveno` command. `remove` is for
   * an uninstall plan.
   */
  kind: "add" | "update" | "remove";
  path: string;
  before: string | null;
  after: string;
  description: string;
  viaCommand?: string[];
  /**
   * Delete the file instead of writing `after`. Only for files Conveno owns outright, such as the
   * OpenCode plugin. `after` is then the empty string.
   */
  deleteFile?: true;
}

export interface Detection {
  installed: boolean;
  version?: string;
  binary?: string;
  configPaths: string[];
}

export interface HookOutput {
  stdout: string;
  /** Only listeners write here: a Claude Code `asyncRewake` hook hands its stderr to the model. */
  stderr?: string;
  /** 2 only from a listener, to wake the CLI (Claude Code `asyncRewake`). */
  exitCode: 0 | 2;
}

export interface AdapterEnv {
  home: string;
  platform: NodeJS.Platform;
  cwd: string;
  exec(cmd: string, args: string[]): Promise<{ code: number; stdout: string }>;
  conveno: { command: string[] };
  /** Process environment as the caller sees it. Adapters read env vars from here, never from process.env. */
  env: Readonly<Record<string, string | undefined>>;
}

export interface HookContext {
  client: ConvenoClient;
  /** The CLI process above the hook, passed to `session.byHost`. */
  hostPid: number;
  /**
   * The CLI whose hook this is (`conveno hook <cli> ...`). A CLI can load another CLI's hook file:
   * Grok reads `~/.claude/settings.json`, so Claude's hooks run inside Grok sessions. When the
   * session that owns `hostPid` is of another CLI, the hook delivers nothing and leaves its
   * messages queued for that CLI's own hooks.
   */
  cli?: CliKind;
  /** Is a process running. Listeners use it to stop when their CLI has exited. */
  isAlive?: (pid: number) => boolean;
}

/**
 * The ways a CLI's adapter can put a message in front of the agent, best last:
 * - `nextTurn`: added to the next prompt the user types.
 * - `endOfTurn`: in auto mode, the waiting messages become the next prompt when a turn ends.
 * - `idleWake`: in auto mode, a session that is already idle is woken when a message arrives.
 */
export interface DeliveryCapabilities {
  nextTurn: boolean;
  endOfTurn: boolean;
  idleWake: boolean;
}

export interface Adapter {
  cli: CliKind;
  displayName: string;
  deliveryTier: "next_turn" | "inbox";
  detect(env: AdapterEnv): Promise<Detection>;
  /** Idempotent: empty when already installed. */
  plan(env: AdapterEnv): Promise<ConfigChange[]>;
  uninstallPlan(env: AdapterEnv): Promise<ConfigChange[]>;
  hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput>;
  /**
   * Hook events that are long-lived listeners, run by `conveno hook` without the 2 s budget
   * (they wait for a message, then exit). Empty or absent: none.
   */
  listenEvents?: readonly string[];
  /**
   * What delivery this adapter sets up for the detected CLI once `plan` is empty. Absent: only
   * what `deliveryTier` says.
   */
  delivery?(detection: Detection): DeliveryCapabilities;
  /** Reads the CLI's own transcript for `conveno peek`. Absent when peek is not supported for this CLI yet. */
  transcript?: TranscriptReader;
}
