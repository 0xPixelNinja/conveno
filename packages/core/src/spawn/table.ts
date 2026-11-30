// What `conveno spawn` runs for each CLI. Every flag here comes from the CLI's own documentation
// or source; `docs` names where. Nothing here is copied code: it is a list of public flags.

export interface SpawnCliSpec {
  /** Program names to look for on PATH, preferred first. */
  binaries: readonly string[];
  /**
   * Arguments (after the program) that start an interactive session. `task` is the first prompt;
   * it is only passed when `interactivePrompt` is true.
   */
  interactive(task: string | undefined): string[];
  /** The CLI takes its first prompt on the command line in interactive mode. */
  interactivePrompt: boolean;
  /** Arguments for the CLI's documented one-shot, non-interactive mode, or null when it has none. */
  headless(task: string, where: { outsideGit: boolean }): string[] | null;
  /** What to know about this entry. Shown by `conveno spawn --help` for unusual CLIs. */
  note: string;
  /** Where each flag above is documented. */
  docs: readonly string[];
  /**
   * The CLI's Agent Client Protocol server on stdio, when it has one. Conveno drives a worker
   * through it with `conveno spawn --acp` (and by default for `--headless`).
   */
  acp?: AcpCliSpec;
}

/** How to start one CLI's ACP server. */
export interface AcpCliSpec {
  /** Program names to look for on PATH, preferred first. Can differ from the CLI's own binary. */
  binaries: readonly string[];
  /** Arguments that start the ACP server on stdio. */
  args: readonly string[];
  /** What to know: an adapter package to install, how sign-in works. */
  note: string;
  /**
   * The npm package that provides the ACP server, when it is not part of the CLI. Conveno never
   * installs or bundles it. With the user's consent it runs the version pinned in `compat.json`
   * through `npx -y`; doctor and spawn name it.
   */
  adapterPackage?: string;
  /** Where the command is documented. */
  docs: readonly string[];
}

export const SPAWN_TABLE: Readonly<Record<string, SpawnCliSpec>> = {
  claude: {
    binaries: ["claude"],
    interactive: (task) => (task === undefined ? [] : [task]),
    interactivePrompt: true,
    headless: (task) => ["-p", task],
    note: "Headless runs cannot ask for approval, so tools that need it are denied. Allow what the task needs in the project's Claude Code settings.",
    docs: [
      'https://code.claude.com/docs/en/cli-reference (claude "query", claude -p)',
      "https://code.claude.com/docs/en/headless",
    ],
    acp: {
      binaries: ["claude-agent-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/claude-agent-acp",
      note: "Claude Code has no ACP server of its own. The third-party npm package @agentclientprotocol/claude-agent-acp provides one and uses the Claude Code sign-in. Run conveno init to let Conveno fetch it with npx, or install it yourself.",
      docs: [
        "https://github.com/agentclientprotocol/claude-agent-acp (Apache-2.0, maintained by the ACP project)",
        "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp (bin claude-agent-acp)",
      ],
    },
  },
  codex: {
    binaries: ["codex"],
    interactive: (task) => (task === undefined ? [] : [task]),
    interactivePrompt: true,
    // `codex exec` refuses a folder that is not a git repository unless told otherwise. Conveno
    // tells it so only for such a folder, because the person ran spawn for that folder.
    headless: (task, { outsideGit }) => [
      "exec",
      ...(outsideGit ? ["--skip-git-repo-check"] : []),
      task,
    ],
    note: "Outside a git repository, `codex exec` is started with --skip-git-repo-check, which turns off Codex's check that the folder is a repository.",
    docs: [
      "https://developers.openai.com/codex/cli/reference (codex [PROMPT], codex exec)",
      "reference/src/codex/codex-rs/tui/src/cli.rs (the optional PROMPT argument)",
    ],
    acp: {
      binaries: ["codex-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/codex-acp",
      note: "Codex has no ACP server of its own. The third-party npm package @agentclientprotocol/codex-acp provides one and uses the Codex sign-in. Run conveno init to let Conveno fetch it with npx, or install it yourself.",
      docs: [
        "https://github.com/agentclientprotocol/codex-acp (Apache-2.0, built on the Codex app server)",
        "https://www.npmjs.com/package/@agentclientprotocol/codex-acp (bin codex-acp)",
        "reference/src/codex/codex-rs/app-server (the app server it drives)",
      ],
    },
  },
  opencode: {
    binaries: ["opencode"],
    interactive: (task) => (task === undefined ? [] : ["--prompt", task]),
    interactivePrompt: true,
    headless: (task) => ["run", task],
    note: "",
    docs: [
      "https://opencode.ai/docs/cli/ (opencode run, the TUI --prompt flag)",
      "reference/src/opencode/packages/cli/src/commands/commands.ts at v2.4.3 (--prompt, run [message...])",
    ],
    acp: {
      binaries: ["opencode"],
      args: ["acp"],
      note: "",
      docs: [
        "https://opencode.ai/docs/cli/acp/ (opencode acp, stdio, protocol version 1)",
        "reference/src/opencode/packages/opencode/src/cli/cmd/acp.ts",
      ],
    },
  },
  cursor: {
    binaries: ["cursor-agent", "agent"],
    interactive: (task) => (task === undefined ? [] : [task]),
    interactivePrompt: true,
    headless: (task) => ["-p", task],
    note: "The installer provides `agent`, older installs `cursor-agent`; both are looked up. Print mode edits workspace files but rejects actions that need approval.",
    docs: [
      'https://cursor.com/docs/cli/using.md (agent "prompt", -p/--print)',
      "https://cursor.com/docs/cli/headless.md",
    ],
    acp: {
      binaries: ["cursor-agent", "agent"],
      args: ["acp"],
      note: "Sign in once with `agent login` first.",
      docs: ["https://cursor.com/docs/cli/acp (agent acp, stdio)"],
    },
  },
  copilot: {
    binaries: ["copilot"],
    interactive: (task) => (task === undefined ? [] : [`--interactive=${task}`]),
    interactivePrompt: true,
    headless: (task) => ["-p", task],
    note: "",
    docs: [
      "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference (-i/--interactive PROMPT, -p)",
    ],
    acp: {
      binaries: ["copilot"],
      args: ["--acp", "--stdio"],
      note: "ACP support in Copilot CLI is in public preview.",
      docs: [
        "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server (copilot --acp --stdio)",
      ],
    },
  },
  antigravity: {
    binaries: ["agy"],
    interactive: () => [],
    interactivePrompt: false,
    headless: (task) => ["-p", task],
    note: "The docs show no way to start the interactive session with a prompt, so the first task is sent as a Conveno message once the session registers. Headless runs use cached sign-in, so sign in once with an interactive `agy`.",
    docs: ["https://antigravity.google/docs/cli/headless.md (agy -p)"],
    acp: {
      binaries: ["agy"],
      args: ["acp"],
      note: "Uses the sign-in cached by an interactive `agy`.",
      docs: ["https://antigravity.google/docs/cli/acp (agy acp, stdio)"],
    },
  },
  grok: {
    binaries: ["grok"],
    interactive: (task) => (task === undefined ? [] : [task]),
    interactivePrompt: true,
    headless: (task) => ["-p", task],
    note: "-p is the short form of --single, a single-turn prompt that prints the answer and exits.",
    docs: [
      "reference/src/grok-build/crates/codegen/xai-grok-pager/src/app/cli.rs (prompt, --single/-p)",
    ],
    acp: {
      binaries: ["grok"],
      args: ["agent", "stdio"],
      note: "",
      docs: [
        "reference/src/grok-build/crates/codegen/xai-grok-pager/src/app/cli.rs (grok agent stdio)",
        "reference/src/grok-build/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md",
      ],
    },
  },
};

export const SPAWN_CLIS: readonly string[] = Object.keys(SPAWN_TABLE);

export const isSpawnCli = (cli: string): boolean => Object.hasOwn(SPAWN_TABLE, cli);

/** The CLIs that have an ACP server Conveno can drive. */
export const ACP_CLIS: readonly string[] = SPAWN_CLIS.filter((c) => SPAWN_TABLE[c]?.acp);

/**
 * A prompt that starts with `-` would be read as a flag by the CLI's argument parser, so it gets
 * a plain lead-in. Every other task text goes through unchanged.
 */
export function safePrompt(task: string): string {
  return task.startsWith("-") ? `Task: ${task}` : task;
}

/** Arguments (after the program) for one spawn. Pure. */
export function buildCliArgs(
  cli: string,
  mode: "interactive" | "headless",
  task: string | undefined,
  where: { outsideGit: boolean } = { outsideGit: false },
): string[] {
  const spec = SPAWN_TABLE[cli];
  if (!spec) throw new Error(`No spawn entry for "${cli}".`);
  const prompt = task === undefined ? undefined : safePrompt(task);
  if (mode === "interactive") return spec.interactive(spec.interactivePrompt ? prompt : undefined);
  if (prompt === undefined) throw new Error("A headless run needs a task.");
  const args = spec.headless(prompt, where);
  if (!args) throw new Error(`${cli} has no non-interactive mode.`);
  return args;
}
