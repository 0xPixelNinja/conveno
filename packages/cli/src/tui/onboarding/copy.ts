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
  "copilot-idle-wake":
    "Copilot can only be woken up when its experimental features are on. Turn them on?",
};

export const friendlyQuestion = (id: string, adapterText: string): string =>
  FRIENDLY_OPTIONS[id] ?? adapterText;

export const WELCOME_LINES = [
  "Your AI coding tools, working as one team.",
  "Claude Code hands out work, the others pick it up, and idle ones wake up when something arrives.",
];

export const installQuestion = (name: string): string =>
  `${name} isn't on this computer yet. Install it for you? It takes about a minute.`;

export const updateQuestion = (name: string, major: boolean): string =>
  major
    ? `${name} needs to move up to version 2 to work with Conveno. That replaces the version you have now. Update it?`
    : `${name} needs an update to work with Conveno. Update it now?`;

export const SAMPLE_TASK = "write tests for the login page";
