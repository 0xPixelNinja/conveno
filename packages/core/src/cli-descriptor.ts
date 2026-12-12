import type { CliKind, DeliveryTier } from "@conveno/protocol";
import type { WorkerModelChoice } from "./helper-models.js";
import type { WorkerAccess } from "./spawn/access.js";

// Everything Conveno knows about one CLI outside its adapter: names, binaries, install route,
// spawn flags. One descriptor per CLI lives in `clis/<cli>.ts`; `clis/index.ts` lists them, and the
// tables other modules read (`SPAWN_TABLE`, the install routes, the names on screen) are built
// from that list. The data sits in core, not in the adapter packages, because core, the daemon
// and the ACP host read it and must not depend on adapters.

/** How to start a CLI in a window. Every flag comes from the CLI's own documentation or source. */
export interface SpawnCliSpec {
  /** Program names to look for on PATH, preferred first. */
  binaries: readonly string[];
  /**
   * Arguments (after the program) that start an interactive session, in a window. `task` is the first prompt;
   * it is only passed when `interactivePrompt` is true.
   */
  interactive(task: string | undefined): string[];
  /**
   * Launch flags that pick the model and effort in a window, before the prompt. Each is a list of
   * separate argv entries; a CLI without a flag for one of them leaves it out.
   */
  modelArgs?(choice: WorkerModelChoice): string[];
  /** The CLI takes its first prompt on the command line in interactive mode. */
  interactivePrompt: boolean;
  /** Where each flag above is documented. */
  docs: readonly string[];
  /**
   * An environment variable a window spawn fills with a fresh random token, made inside the new
   * terminal (`conveno spawn-run`) and never written anywhere. Antigravity takes it as its language
   * server's security token, so Conveno can wake the window without a step in the chat.
   */
  windowTokenEnv?: string;
  /**
   * The CLI's Agent Client Protocol server on stdio, when it has one. Conveno drives a helper
   * through it for every background spawn; a window spawn runs the CLI itself.
   */
  acp?: AcpCliSpec;
}

/** How to start one CLI's ACP server. */
export interface AcpCliSpec {
  /** Program names to look for on PATH, preferred first. Can differ from the CLI's own binary. */
  binaries: readonly string[];
  /** Arguments that start the ACP server on stdio. */
  args: readonly string[];
  /**
   * The ACP session mode id to set for each access preset. The host sets it only when the agent
   * lists it in `session/new`. Absent: the CLI's mode is left alone.
   */
  modes?: Partial<Record<WorkerAccess, string>>;
  /**
   * Environment variables added to the server for an access preset. OpenCode's build agent runs
   * shell commands without asking, so edit access sets a permission config that makes it ask.
   * A value that is a JSON object is merged into one the user already set; ours wins.
   */
  accessEnv?: Partial<Record<WorkerAccess, Readonly<Record<string, string>>>>;
  /**
   * `_meta` for `session/new`. Grok uses it to turn off its own always-approve for the helper's
   * session, so every call it would ask about reaches Conveno, which applies the access preset.
   */
  sessionMeta?: Readonly<Record<string, boolean | string>>;
  /** What to know: an adapter package to install, how sign-in works. */
  note: string;
  /**
   * The npm package that provides the ACP server, when it is not part of the CLI. Conveno never
   * installs or bundles it. With the user's consent it runs the version pinned in `compat.json`
   * through `npx -y`; doctor and spawn name it.
   */
  adapterPackage?: string;
  /**
   * The environment variable through which the adapter runs the user's own CLI, and the program
   * names to look for on PATH. Without it an adapter package runs the CLI copy it bundles, which
   * can be older or newer than the one the user signed in with. A value the user set is kept.
   */
  cliPath?: { env: string; binaries: readonly string[] };
  /** Where the command is documented. */
  docs: readonly string[];
}

/** The vendor's own install route. Never add others or build commands from user text. */
export type InstallRoute =
  /** `curl -fsSL <sh> | bash`, or `irm <ps> | iex` on Windows. */
  | { kind: "script"; sh: string; ps: string }
  /** `npm install -g <package>`. */
  | { kind: "npm"; package: string };

/**
 * A folder the install route puts the binary in, beyond what PATH already has. `only` limits it
 * to Windows or to every other platform.
 */
export type InstallDir =
  | { from: "home"; path: readonly string[]; only?: "win32" | "posix" }
  /** `%LOCALAPPDATA%`, else `<home>\AppData\Local`. */
  | { from: "localAppData"; path: readonly string[]; only?: "win32" | "posix" }
  /** `npm prefix -g` (with `bin` below it outside Windows). */
  | { from: "npmPrefix" };

/** How the agent of a CLI starts Conveno helpers through the launcher (see `launcher.ts`). */
export interface LauncherUse {
  /**
   * Windows: run the PATH `conveno.cmd` when it is this install, and never a plain `conveno`.
   * False: a plain `conveno` whenever the PATH one is this install.
   */
  winCmdShim: boolean;
}

export interface CliDescriptor {
  id: CliKind;
  /** The name on screen: "Grok Build". */
  name: string;
  /** Lowercase, as a person would say it in a sentence. */
  shortName: string;
  /** Support is in beta from this version up. Versions shown from here on carry "(beta)" (`versionLabel`). */
  betaFrom?: string;
  /**
   * Program names to look for on PATH, preferred first. The first is also the name of the window
   * process onboarding looks for.
   */
  binaries: readonly string[];
  install: {
    route: InstallRoute;
    dirs: readonly InstallDir[];
  };
  /** What `conveno spawn` runs. */
  spawn: Omit<SpawnCliSpec, "binaries">;
  /**
   * The CLI's window is one host process: a second MCP server under the same host process (a
   * reconnect, Grok's new MCP per `/new`) belongs to the window's session, so it attaches to it
   * instead of making a row. False when one host process can serve several windows (Codex's
   * app-server), where only the thread id tells them apart.
   */
  oneWindowPerHost: boolean;
  /**
   * How a message reaches an idle session of this CLI: `next_turn` when its hooks can hand text to
   * the agent at the next turn, `inbox` when the agent has to pull it. Background (ACP) helpers
   * are always `acp`; the daemon sets that itself.
   */
  deliveryTier: Extract<DeliveryTier, "next_turn" | "inbox">;
  /** The agent runs Conveno helpers through the launcher. Absent: it does not. */
  launcher?: LauncherUse;
  /** The `_meta` key of an MCP request that names the CLI's conversation. Absent: none. */
  conversationMetaKey?: string;
}
