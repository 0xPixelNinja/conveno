// Words the onboarding shows. Plain, warm, short (see tui/DESIGN.md, "Voice").
import type { CliKind } from "@conveno/protocol";

/** Display names. */
export const TOOL_NAMES: Record<CliKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok Build",
  cursor: "Cursor",
};

/** The order the tools are listed in. */
export const TOOL_ORDER: readonly CliKind[] = [
  "claude",
  "codex",
  "copilot",
  "opencode",
  "antigravity",
  "grok",
  "cursor",
];

/** Lowercase short names, as a person would say them in a sentence. */
export const SHORT_NAMES: Record<CliKind, string> = {
  claude: "claude",
  codex: "codex",
  copilot: "copilot",
  opencode: "opencode",
  antigravity: "antigravity",
  grok: "grok",
  cursor: "cursor",
};

export const toolName = (cli: CliKind, fallback?: string): string =>
  TOOL_NAMES[cli] ?? fallback ?? cli;

/** Friendly wording for optional setups, by the adapter's option id. Unknown ids use the adapter's text. */
export const FRIENDLY_OPTIONS: Record<string, string> = {
  "codex-trust-hooks": "Approve Conveno in Codex now, so it doesn't ask you the first time?",
  "antigravity-allow-relay":
    "Approve Conveno in Antigravity now, so it doesn't ask you the first time?",
  "copilot-idle-wake":
    "Let Conveno wake Copilot when it's idle? This turns on Copilot's experimental features.",
};

export const friendlyQuestion = (id: string, adapterText: string): string =>
  FRIENDLY_OPTIONS[id] ?? adapterText;

export const WELCOME_LINES = [
  "Your AI coding tools, working as one team.",
  "One leads, the others pick up the work, even when idle.",
];

export const installQuestion = (name: string): string =>
  `${name} isn't installed. Install it now? It takes about a minute.`;

export const updateQuestion = (name: string, major: boolean): string =>
  major
    ? `${name} needs version 2 to work with Conveno. This replaces your current version. Update?`
    : `${name} needs an update to work with Conveno. Update now?`;

export const SAMPLE_TASK = "write tests for the login page";

/**
 * What each tool asks the first time it runs with Conveno, with the exact label to pick. The
 * labels are the tools' own: Codex's startup hook review (codex-rs tui startup_hooks_review.rs),
 * Copilot's extension prompt (asked once per folder) and Antigravity's command approval.
 */
export const FIRST_RUN_APPROVALS: Partial<Record<CliKind, string>> = {
  codex: 'Codex: when it says "Hooks need review", choose "Trust all and continue".',
  copilot:
    'Copilot: when it asks to launch "user:conveno", choose "Yes, and always allow". It asks once per folder.',
  antigravity:
    'Antigravity: when it asks to run Conveno\'s helper, choose the "always allow" option that saves to settings.',
};
