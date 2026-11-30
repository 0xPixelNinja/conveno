import type { Theme } from "@conveno/brand";
import type { connect } from "@conveno/client";
import type { Adapter, AdapterEnv, Ancestry, CliCompat } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";

/** Everything a command touches outside its own arguments. Tests build one with fakes. */
export interface Ctx {
  home: string;
  platform: NodeJS.Platform;
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  dataDir: string;
  /** Daemon socket. Undefined means the client's platform default. */
  socketPath?: string;
  /** Path to the daemon's entry script, passed to every `connect`. */
  daemonEntry?: string;
  /** Command that starts this conveno, written into CLI configs. */
  conveno: { command: string[] };
  /** Node and this install's script, which terminals opened by `conveno spawn` run. */
  spawnRunner?: string[];
  adapters: Adapter[];
  /** Tested and minimum CLI versions. Undefined means the table that ships with Conveno. */
  compat?: Partial<Record<CliKind, CliCompat>>;
  exec: AdapterEnv["exec"];
  theme: Theme;
  /** Standard output: results. */
  out(text: string): void;
  /** Standard error: warnings, errors, prompts. */
  err(text: string): void;
  /** Can we ask the user a question. */
  interactive: boolean;
  confirm(question: string, defaultYes: boolean): Promise<boolean>;
  /** Ask for a line of text. Resolves to the answer, trimmed. */
  prompt(question: string): Promise<string>;
  now(): Date;
  readStdin(): Promise<string>;
  connect: typeof connect;
  /**
   * This process's ancestors and its host CLI pid, read within `timeoutMs`. Never rejects: when
   * the process table cannot be read it answers the direct parent with `complete: false`.
   */
  ancestry(timeoutMs: number): Promise<Ancestry>;
  /**
   * Set by the real `conveno hook`: this process's parent pid and Conveno's own bin paths. A hook
   * with it asks the daemon (`session.hostOf`) which process is the host CLI instead of reading
   * the process table itself, and falls back to `ancestry` when the daemon cannot say. Tests that
   * drive `ancestry` leave it unset.
   */
  hostLookup?: { ppid: number; launcherPaths: string[] };
  /** Is a process with this pid running. */
  isAlive(pid: number): boolean;
  /** Command line of a process, or null when the OS does not say. */
  commandLineOf(pid: number): Promise<string | null>;
  /** Ask the OS to end a process (SIGTERM, or TerminateProcess on Windows). Throws on failure. */
  kill(pid: number): void;
  /** How long `daemon stop` waits for the daemon to go away. */
  stopTimeoutMs: number;
  runMcp(opts: { cli: CliKind; daemonEntry?: string }): Promise<void>;
  /** Run a hook within this many ms or give up. */
  hookTimeoutMs: number;
  /** Budget of a permission hook, which may wait for the orchestrator. Default: core's. */
  permissionHookTimeoutMs?: number;
}

export const adapterEnv = (ctx: Ctx, opts: { permissionRelay?: boolean } = {}): AdapterEnv => ({
  home: ctx.home,
  platform: ctx.platform,
  cwd: ctx.cwd,
  exec: ctx.exec,
  conveno: ctx.conveno,
  env: ctx.env,
  ...(opts.permissionRelay ? { permissionRelay: true } : {}),
});

export const connectOpts = (
  ctx: Pick<Ctx, "dataDir" | "socketPath" | "daemonEntry">,
  autoStart: boolean,
) => ({
  kind: "cli" as const,
  dataDir: ctx.dataDir,
  autoStart,
  ...(ctx.socketPath ? { socketPath: ctx.socketPath } : {}),
  ...(ctx.daemonEntry ? { daemonEntry: ctx.daemonEntry } : {}),
});
