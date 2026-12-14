import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { CliKind } from "@conveno/protocol";
import type { ConvenoClient } from "./client.js";
import { CLIS, cliDescriptor } from "./clis/index.js";
import type { Launcher } from "./launcher.js";
import type { TurnEndNote } from "./turn-spool.js";
import type { DaemonWake } from "./waker.js";

/**
 * Is the CLI's window one host process, so a second MCP server under it belongs to the window's
 * session (see `CliDescriptor.oneWindowPerHost`).
 */
export const oneWindowPerHost = (cli: CliKind): boolean => CLIS[cli].oneWindowPerHost;

/** The delivery tier of a CLI's own (non-ACP) sessions; an unknown CLI gets `inbox`. */
export const cliDeliveryTier = (cli: string): "next_turn" | "inbox" =>
  cliDescriptor(cli)?.deliveryTier ?? "inbox";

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
  /**
   * Also remove the file's folder when nothing else is left in it: after `deleteFile`, and on
   * uninstall for a file this change created (it is kept in the manifest). A number climbs that
   * many folders, stopping at the first one that is not empty.
   */
  pruneEmptyDir?: true | number;
  /**
   * Uninstall only: apply this change even when no setup wrote the file, because the CLI itself
   * wrote Conveno's entry there (Antigravity enables our plugin in its config.json on first start).
   */
  strayEntry?: true;
  /** POSIX file mode for the written file (such as 0o755 for a script). Absent: keep the file's mode, or 0o644. */
  mode?: number;
}

/**
 * `pruneEmptyDir` for a file Conveno writes into a folder that is not there yet, so uninstall
 * takes the folder away again once it is empty. A folder that already exists is not Conveno's:
 * nothing is set for it. Call it while planning, before anything is written.
 */
export function pruneIfNew(file: string): { pruneEmptyDir: true } | Record<string, never> {
  return existsSync(dirname(file)) ? {} : { pruneEmptyDir: true };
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
  /**
   * `command` starts this conveno and is written into CLI configs. `bin` is the absolute path of
   * its entry script, for configs that must start it as `node <bin>` (an Antigravity sidecar).
   */
  conveno: { command: string[]; bin?: string; launcher?: Launcher };
  /** Process environment as the caller sees it. Adapters read env vars from here, never from process.env. */
  env: Readonly<Record<string, string | undefined>>;
}

export interface HookContext {
  client: ConvenoClient;
  /**
   * The CLI process above the hook, when already known (tests, or after `resolveHostPid`). Read it
   * through `hostPidOf(ctx)`: finding the host walks the process tree, which a hook that knows its
   * conversation usually never needs (`session.bind` with `ppid`).
   */
  hostPid?: number;
  /** The hook process's direct parent pid, free to read. The daemon's fast path matches it. */
  ppid?: number;
  /** The command line of a process, or null when unknown. Default: `readCommandLine`. Tests set it. */
  readCommandLine?: (pid: number) => Promise<string | null>;
  /** Walks up to the host CLI on first call (memoised). Undefined: no session of the CLI is online. */
  resolveHostPid?: () => Promise<number | undefined>;
  /**
   * The folder the hook's session works in, when the CLI shares one host process between folders
   * (OpenCode 2.x). Passed to `session.byHost` to tell those sessions apart. Unset elsewhere.
   */
  cwd?: string;
  /**
   * The CLI's own id for the session the hook runs in (OpenCode's `sessionID`), when the hook input
   * carries one. Passed to `session.byHost`: the session that holds it owns the hook, and with no
   * such session nothing does (no guess by pid and folder).
   */
  nativeId?: string;
  /**
   * This hook starts a turn in the conversation `nativeId` names (a session start, a prompt, a
   * model call), so the window's session may move to it (`session.bind`). Absent or false: a hook
   * of any other conversation than the session's current one is ignored.
   */
  turnStart?: boolean;
  /**
   * Re-arm only: a hook that keeps a conversation armed binds only a session that already holds
   * `nativeId`, and never moves a window (an idle window on its home screen) to it.
   */
  holderOnly?: boolean;
  /**
   * The folder the conversation `nativeId` works in, when the hook input names one. Passed to
   * `session.bind`, where only a host that serves many conversations (agy's `remote-control
   * serve`) uses it, to start or move that conversation's session.
   */
  workspace?: string;
  /**
   * The process id of the window the hook speaks for (OpenCode's terminal app). With it the hook
   * finds the window's own session (`session.window`) instead of going by the host pid and folder,
   * so two windows in one folder stay apart. Unset elsewhere.
   */
  windowPid?: number;
  /**
   * The CLI whose hook this is (`conveno hook <cli> ...`). A CLI can load another CLI's hook file:
   * Grok reads `~/.claude/settings.json`, so Claude's hooks run inside Grok sessions. When the
   * session that owns `hostPid` is of another CLI, the hook delivers nothing and leaves its
   * messages queued for that CLI's own hooks.
   */
  cli?: CliKind;
  /** Is a process running. Listeners use it to stop when their CLI has exited. */
  isAlive?: (pid: number) => boolean;
  /**
   * Epoch ms by which a short hook must have its output, set by the hook runner from its own
   * timeout. The delivery helpers put messages handed over later back to queued. Unset for
   * listeners, which have no such limit.
   */
  deadline?: number;
  /**
   * Starts `conveno <args>` as a background process that outlives this hook (its own session, no
   * terminal). For a hook that must leave something running, such as Grok's window listener. Unset
   * when the runner cannot (tests).
   */
  startBackground?: (args: string[]) => void | Promise<void>;
}

/**
 * The ways a CLI's adapter can put a message in front of the agent, best last:
 * - `nextTurn`: added to the next prompt the user types.
 * - `endOfTurn`: the waiting messages become the next prompt when a turn ends.
 * - `idleWake`: a session that is already idle is woken when a message arrives.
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

/**
 * A yes/no question `conveno init` asks before planning. `plan` takes the ids answered yes in
 * `opts.accept`. An adapter whose idle wake depends on one reports idle wake only once it is on.
 */
export interface OptionalSetup {
  id: string;
  /** One plain line, asked as yes/no. */
  question: string;
  /** Pre-selected to yes. `conveno setup --yes` says yes to it unless `--accept` names the ones wanted. Default no. */
  defaultYes?: boolean;
  /**
   * A one-time approval the tool would otherwise ask for on first run, not a feature. Setup shows
   * the tool's first-run note only when this is not `enabled`. Not counted for idle wake.
   */
  approval?: boolean;
  /** False: this tool cannot take it (too old), so it is not offered. Absent: offered. */
  available?(env: AdapterEnv): Promise<boolean>;
  /** Already set up: init does not ask, and `plan` keeps it up to date. */
  enabled(env: AdapterEnv): Promise<boolean>;
  /**
   * For an option that is not a file edit: runs once the planned files are written, when the user
   * said yes. A failure is reported to the user in one line and never fails the setup.
   */
  apply?(env: AdapterEnv): Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * Files `apply` changes through the tool itself, outside the plan, and one plain line saying
   * so. Setup shows the line with the plan and backs the files up before anything is written.
   */
  applyWrites?(env: AdapterEnv): { paths: string[]; note: string };
}

/** One `conveno doctor` warning: what is wrong, how to fix it, and optionally why it matters. */
export interface DoctorWarning {
  what: string;
  fix: string;
  why?: string;
}

export interface Adapter {
  cli: CliKind;
  displayName: string;
  deliveryTier: "next_turn" | "inbox";
  detect(env: AdapterEnv): Promise<Detection>;
  /** Idempotent: empty when already installed. `accept`: ids of `optional` entries answered yes. */
  plan(env: AdapterEnv, opts?: { accept?: readonly string[] }): Promise<ConfigChange[]>;
  /** Questions init asks for parts that are off unless the user says yes. */
  optional?: readonly OptionalSetup[];
  /** Plain lines `conveno doctor` prints under this CLI, such as a one-time approval it asks for. */
  doctorNotes?(env: AdapterEnv): Promise<string[]>;
  /** `conveno doctor`'s table note for a CLI that wakes idle sessions: how it does it. */
  wakeNote?(env: AdapterEnv, detection: Detection): Promise<string | undefined>;
  /** Warnings `conveno doctor` prints and counts for this CLI: something keeps a part from working. */
  doctorWarnings?(env: AdapterEnv): Promise<DoctorWarning[]>;
  /**
   * `baseline` is the files as they were before the install, when `conveno uninstall` still has
   * the backup. Without it an emptied list or object is taken to be Conveno's and goes.
   */
  uninstallPlan(env: AdapterEnv, baseline?: Baseline): Promise<ConfigChange[]>;
  hook(event: string, input: unknown, ctx: HookContext): Promise<HookOutput>;
  /**
   * What an end-of-turn event reports (the conversation, how it ended, the final answer), read off
   * the hook's input alone. `conveno hook` keeps it on disk until the daemon has taken the turn
   * end, so a daemon that is frozen, restarting or too slow does not lose the result and leave the
   * session "working". Undefined: this event is not a turn end, or the input names no conversation.
   */
  turnEnd?(event: string, input: unknown): TurnEndNote | undefined;
  /**
   * Called instead of `hook` when no session of this CLI is online (its MCP server may not have
   * registered yet). Prints nothing; best effort, it must not throw or take long.
   */
  hookWithoutSession?(event: string, input: unknown): Promise<void>;
  /**
   * Called instead of `hook` when the daemon cannot be reached (a first window after boot starts
   * before the daemon: it starts with the CLI's MCP server). A hook never starts the daemon. Only
   * for what must not wait for it, such as starting a background listener. Prints nothing; best
   * effort, it must not throw or take long.
   */
  hookWithoutDaemon?(
    event: string,
    input: unknown,
    ctx: Pick<HookContext, "startBackground">,
  ): Promise<void>;
  /**
   * Hook events that are long-lived listeners, run by `conveno hook` without the 2 s budget
   * (they wait for a message, then exit). Empty or absent: none.
   */
  listenEvents?: readonly string[];
  /**
   * Hook events that may wait for the person (Claude Code's PermissionRequest): `conveno hook` gives
   * them no 2 s budget and prints what they return on stdout, exit 0.
   */
  waitEvents?: readonly string[];
  /**
   * How long `conveno hook` lets this event run, in ms, when it is more than the usual 2 s (an
   * Antigravity `PreToolUse` that waits for an answer from Conveno's screen). Absent or
   * `undefined`: the usual budget. It must stay under the timeout the CLI's hook file sets.
   */
  hookBudgetMs?(event: string): number | undefined;
  /**
   * What delivery this adapter sets up for the detected CLI once `plan` is empty. Absent: only
   * what `deliveryTier` says.
   */
  delivery?(detection: Detection): DeliveryCapabilities;
  /**
   * Wakes an idle session from inside the daemon by running a command (Codex `codex queue`).
   * The daemon entry passes it in `DaemonOptions.wakers`. Absent: the CLI wakes through a listener.
   */
  daemonWake?: DaemonWake;
}
