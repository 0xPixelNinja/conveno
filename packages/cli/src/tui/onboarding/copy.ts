// Words the onboarding shows. Plain, warm, short (see tui/DESIGN.md, "Voice").
import { CLI_DESCRIPTORS } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { TOOL_NAMES } from "../names.js";

/** The order the tools are listed in. */
export const TOOL_ORDER: readonly CliKind[] = CLI_DESCRIPTORS.map((d) => d.id);

/** Lowercase short names, as a person would say them in a sentence. */
export const SHORT_NAMES = Object.fromEntries(
  CLI_DESCRIPTORS.map((d) => [d.id, d.shortName]),
) as Record<CliKind, string>;

export const toolName = (cli: CliKind, fallback?: string): string => {
  const name = TOOL_NAMES[cli] ?? fallback ?? cli;
  const beta = CLI_DESCRIPTORS.find((d) => d.id === cli)?.beta;
  return beta ? `${name} (${beta})` : name;
};

export const WELCOME_LINES = [
  "Your AI coding tools, working as one team.",
  "One leads, the others pick up the work.",
];

export const installQuestion = (name: string): string =>
  `${name} isn't installed. Install it now? It takes about a minute.`;

/** Shown under "{Name} isn't installed" when the installer has no hint of its own. */
export const MISSING_TEXT =
  "Install it, then open Conveno again and choose Your tools, then Set up again.";

export const updateQuestion = (name: string, major: boolean): string =>
  major
    ? `${name} needs version 2 to work with Conveno. This replaces your current version. Update?`
    : `${name} needs an update to work with Conveno. Update now?`;

export const SAMPLE_TASK = "write tests for the login page";

/**
 * What each tool asks the first time it runs with Conveno, with the exact label to pick. The
 * labels are the tools' own: Codex's startup hook review (codex-rs tui startup_hooks_review.rs)
 * and Antigravity's command approval.
 */
export const FIRST_RUN_APPROVALS: Partial<Record<CliKind, string>> = {
  codex:
    'Codex: when it says "Hooks need review", choose "Review hooks" and trust only the ones that run `conveno hook codex`.',
  antigravity:
    'Antigravity: when it asks to run Conveno\'s helper, choose the "always allow" option that saves to settings.',
};
