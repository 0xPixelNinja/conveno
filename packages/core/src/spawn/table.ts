import type { WorkerModelChoice } from "../worker-models.js";
import type { WorkerAccess } from "./access.js";

// What `conveno spawn` runs for each CLI. Every flag here comes from the CLI's own documentation
// or source; `docs` names where. Nothing here is copied code: it is a list of public flags.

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
   * The CLI's Agent Client Protocol server on stdio, when it has one. Conveno drives a worker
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
    modelArgs: (c) => [
      ...(c.model ? ["--model", c.model] : []),
      ...(c.effort ? ["--effort", c.effort] : []),
    ],
    interactivePrompt: true,
    docs: ['https://code.claude.com/docs/en/cli-reference (claude "query")'],
    acp: {
      binaries: ["claude-agent-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/claude-agent-acp",
      // Mode ids as claude-agent-acp 0.110.0 reports them in session/new.
      modes: { read: "plan", edit: "acceptEdits", full: "bypassPermissions" },
      note: "Claude Code has no ACP server of its own. The ACP project's npm package @agentclientprotocol/claude-agent-acp provides one and uses the Claude Code sign-in. Run conveno init to let Conveno fetch it with npx, or install it yourself.",
      docs: [
        "https://github.com/agentclientprotocol/claude-agent-acp (Apache-2.0, maintained by the ACP project)",
        "https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp (bin claude-agent-acp)",
      ],
    },
  },
  codex: {
    binaries: ["codex"],
    interactive: (task) => (task === undefined ? [] : [task]),
    // Effort is `-c model_reasoning_effort=<e>`, Codex's config key for reasoning effort.
    modelArgs: (c) => [
      ...(c.model ? ["-m", c.model] : []),
      ...(c.effort ? ["-c", `model_reasoning_effort=${c.effort}`] : []),
    ],
    interactivePrompt: true,
    docs: [
      "https://developers.openai.com/codex/cli/reference (codex [PROMPT])",
      "reference/src/codex/codex-rs/tui/src/cli.rs (the optional PROMPT argument)",
    ],
    acp: {
      binaries: ["codex-acp"],
      args: [],
      adapterPackage: "@agentclientprotocol/codex-acp",
      // Mode ids as codex-acp 2.10.0 reports them in session/new.
      modes: { read: "read-only", edit: "workspace-write", full: "agent-full-access" },
      note: "Codex has no ACP server of its own. The ACP project's npm package @agentclientprotocol/codex-acp provides one and uses the Codex sign-in. Run conveno init to let Conveno fetch it with npx, or install it yourself.",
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
    // The TUI has no effort flag; effort is ignored in a window.
    modelArgs: (c) => (c.model ? ["-m", c.model] : []),
    interactivePrompt: true,
    docs: [
      "https://opencode.ai/docs/cli/ (the TUI --prompt flag)",
      "reference/src/opencode/packages/cli/src/commands/commands.ts at v2.4.3 (--prompt)",
    ],
    acp: {
      binaries: ["opencode"],
      args: ["acp"],
      // opencode 2.4.3 has build and plan only; edit and full share build.
      modes: { read: "plan", edit: "build", full: "build" },
      note: "",
      docs: [
        "https://opencode.ai/docs/cli/acp/ (opencode acp, stdio, protocol version 1)",
        "reference/src/opencode/packages/opencode/src/cli/cmd/acp.ts",
      ],
    },
  },
  antigravity: {
    binaries: ["agy"],
    interactive: () => [],
    modelArgs: (c) => [
      ...(c.model ? ["--model", c.model] : []),
      ...(c.effort ? ["--effort", c.effort] : []),
    ],
    interactivePrompt: false,
    // The docs show no way to start the interactive session with a prompt, so a window spawn
    // sends the first task as a Conveno message once the session registers.
    docs: ["https://antigravity.google/docs/cli/acp (agy)"],
    acp: {
      binaries: ["agy"],
      args: ["acp"],
      // agy 1.5.22 modes: default, accept-edits, plan.
      modes: { read: "plan", edit: "accept-edits", full: "default" },
      note: "Uses the sign-in cached by an interactive `agy`.",
      docs: ["https://antigravity.google/docs/cli/acp (agy acp, stdio)"],
    },
  },
  grok: {
    binaries: ["grok"],
    interactive: (task) => (task === undefined ? [] : [task]),
    modelArgs: (c) => [
      ...(c.model ? ["-m", c.model] : []),
      ...(c.effort ? ["--reasoning-effort", c.effort] : []),
    ],
    interactivePrompt: true,
    docs: ["reference/src/grok-build/crates/codegen/xai-grok-pager/src/app/cli.rs (prompt)"],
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

/** Arguments (after the program) for a window spawn: the interactive CLI, with the first task. */
export function buildCliArgs(
  cli: string,
  task: string | undefined,
  choice: WorkerModelChoice = {},
): string[] {
  const spec = SPAWN_TABLE[cli];
  if (!spec) throw new Error(`No spawn entry for "${cli}".`);
  return [
    ...(spec.modelArgs?.(choice) ?? []),
    ...spec.interactive(
      spec.interactivePrompt && task !== undefined ? safePrompt(task) : undefined,
    ),
  ];
}
