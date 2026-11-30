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
  headless(task: string): string[] | null;
  /** What to know about this entry. Shown by `conveno spawn --help` for unusual CLIs. */
  note: string;
  /** Where each flag above is documented. */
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
  },
  codex: {
    binaries: ["codex"],
    interactive: (task) => (task === undefined ? [] : [task]),
    interactivePrompt: true,
    headless: (task) => ["exec", task],
    note: "`codex exec` refuses to run outside a git repository.",
    docs: [
      "https://developers.openai.com/codex/cli/reference (codex [PROMPT], codex exec)",
      "reference/src/codex/codex-rs/tui/src/cli.rs (the optional PROMPT argument)",
    ],
  },
  opencode: {
    binaries: ["opencode"],
    interactive: (task) => (task === undefined ? [] : ["--prompt", task]),
    interactivePrompt: true,
    headless: (task) => ["run", task],
    note: "",
    docs: [
      "https://opencode.ai/docs/cli/ (opencode run, the TUI --prompt flag)",
      "reference/src/opencode/packages/opencode/src/cli/cmd/tui.ts (--prompt)",
      "reference/src/opencode/packages/opencode/src/cli/cmd/run.ts (run [message..])",
    ],
  },
  gemini: {
    binaries: ["gemini"],
    interactive: (task) => (task === undefined ? [] : ["--prompt-interactive", task]),
    interactivePrompt: true,
    headless: (task) => ["--prompt", task],
    note: "--prompt-interactive runs the prompt and then stays in the interactive session.",
    docs: [
      "https://geminicli.com/docs/cli/headless/ (-p, --prompt)",
      "reference/src/gemini-cli/packages/cli/src/config/config.ts (prompt, prompt-interactive)",
    ],
  },
  qwen: {
    binaries: ["qwen"],
    interactive: (task) => (task === undefined ? [] : ["--prompt-interactive", task]),
    interactivePrompt: true,
    headless: (task) => ["--prompt", task],
    note: "--prompt-interactive runs the prompt and then stays in the interactive session.",
    docs: [
      "reference/src/qwen-code/packages/cli/src/config/config.ts (prompt, prompt-interactive)",
    ],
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
  },
  antigravity: {
    binaries: ["agy"],
    interactive: () => [],
    interactivePrompt: false,
    headless: (task) => ["-p", task],
    note: "The docs show no way to start the interactive session with a prompt, so the first task is sent as a Conveno message once the session registers. Headless runs use cached sign-in, so sign in once with an interactive `agy`.",
    docs: ["https://antigravity.google/docs/cli/headless.md (agy -p)"],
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
  },
};

export const SPAWN_CLIS: readonly string[] = Object.keys(SPAWN_TABLE);

export const isSpawnCli = (cli: string): boolean => Object.hasOwn(SPAWN_TABLE, cli);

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
): string[] {
  const spec = SPAWN_TABLE[cli];
  if (!spec) throw new Error(`No spawn entry for "${cli}".`);
  const prompt = task === undefined ? undefined : safePrompt(task);
  if (mode === "interactive") return spec.interactive(spec.interactivePrompt ? prompt : undefined);
  if (prompt === undefined) throw new Error("A headless run needs a task.");
  const args = spec.headless(prompt);
  if (!args) throw new Error(`${cli} has no non-interactive mode.`);
  return args;
}
