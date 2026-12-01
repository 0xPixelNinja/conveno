import type { CliKind } from "@conveno/protocol";
import type { ConvenoClient } from "./client.js";
import type { TranscriptReader } from "./transcript.js";

/** The part of a CLI's setup a change belongs to. */
export type ConfigComponent = "mcp" | "hooks";

/** One piece a change adds or fixes, such as one hook event or the plugin file. */
export interface ConfigPart {
  /** Plain name, such as "Stop hook". `conveno doctor --verbose` lists it. */
  name: string;
  /** `add`: not there yet. `update`: there, but from an older Conveno. */
  kind: "add" | "update";
}

export interface ConfigChange {
  /** Which part of the setup this change adds or fixes. `conveno doctor` reads it. */
  component: ConfigComponent;
  /** The pieces this change adds or fixes. Absent: the whole component. */
  parts?: ConfigPart[];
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
  /** Plan the experimental permission relay hook too. Off unless the person asked for it. */
  permissionRelay?: boolean;
}

export interface HookContext {
  client: ConvenoClient;
  /** The CLI process above the hook, passed to `session.byHost`. */
  hostPid: number;
  /**
   * The folder the hook's session works in, when the CLI shares one host process between folders
   * (OpenCode 2.x). Passed to `session.byHost` to tell those sessions apart. Unset elsewhere.
   */
  cwd?: string;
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

/**
 * What a file looked like before Conveno's install, by path: its text, or null when it did not
 * exist. `conveno uninstall` passes it when a file changed since init, so the edit-in-place
 * fallback can keep a list or object the user already had, even when it is now empty.
 */
export type Baseline = ReadonlyMap<string, string | null>;

export interface Adapter {
  cli: CliKind;
  displayName: string;
  deliveryTier: "next_turn" | "inbox";
  detect(env: AdapterEnv): Promise<Detection>;
  /** Idempotent: empty when already installed. */
  plan(env: AdapterEnv): Promise<ConfigChange[]>;
  /**
   * `baseline` is the files as they were before the install, when `conveno uninstall` still has
   * the backup. Without it an emptied list or object is taken to be Conveno's and goes.
   */
  uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]>;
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
  /** Is the experimental permission relay hook in the CLI's config. Absent: the CLI has none. */
  permissionHookInstalled?(env: AdapterEnv): Promise<boolean>;
}
