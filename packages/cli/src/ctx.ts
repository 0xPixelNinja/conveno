import type { Theme } from "@conveno/brand";
import type { connect } from "@conveno/client";
import type {
  Adapter,
  AdapterEnv,
  Ancestry,
  CliCompat,
  Launcher,
  ProcessIo,
  Usage,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import type { InstallDeps } from "./installers.js";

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
  conveno: { command: string[]; bin?: string; launcher?: Launcher };
  /** Node and this install's script, which terminals opened by `conveno spawn` run. */
  spawnRunner?: string[];
  adapters: Adapter[];
  /** Version rules per CLI. Undefined means doctor reads the public copy, the cache or the bundled one. */
  compat?: Partial<Record<CliKind, CliCompat>>;
  /** The fetch doctor uses for the version rules. Default: the global fetch. For tests. */
  compatFetch?: typeof fetch;
  exec: AdapterEnv["exec"];
  /** The user id launchd needs for `kickstart`. Default: `process.getuid()`. For tests. */
  uid?: number;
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
  /** Runs the adapter downloads of setup (`acp-warm.ts`), for tests. Undefined: the real one. */
  warmRunner?: {
    run(file: string, args: string[], timeoutMs: number): Promise<number | null>;
  };
  /** How the process table is read, for tests. Undefined: the real one. */
  processIo?: ProcessIo;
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
  /** For tests: the installer, the script's path and the fetch that `conveno update` and the u key use. */
  updater?: { install: InstallDeps; scriptPath: string | undefined; fetch?: typeof fetch };
  /** Anonymous usage data. Undefined (tests): nothing is sent. */
  usage?: Usage;
}

export const adapterEnv = (ctx: Ctx): AdapterEnv => ({
  home: ctx.home,
  platform: ctx.platform,
  cwd: ctx.cwd,
  exec: ctx.exec,
  conveno: ctx.conveno,
  env: ctx.env,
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
