// Words the onboarding shows. Plain, warm, short (see tui/DESIGN.md, "Voice").
import { CLI_DESCRIPTORS } from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { TOOL_NAMES } from "../names.js";

/** The order the tools are listed in. */
export const TOOL_ORDER: readonly CliKind[] = CLI_DESCRIPTORS.map((d) => d.id);

export const toolName = (cli: CliKind, fallback?: string): string => {
  const name = TOOL_NAMES[cli] ?? fallback ?? cli;
  return name;
};

export const WELCOME_LINE = "Your AI coding tools, working together.";

export const installQuestion = (name: string): string =>
  `${name} isn't installed. Install it now? It takes about a minute.`;

/** Shown under "{Name} isn't installed" when the installer has no hint of its own. */
export const MISSING_TEXT =
  "Install it, then open Conveno again and choose Your tools, then Set up again.";

export const updateQuestion = (name: string, major: boolean): string =>
  major
    ? `${name} needs version 2 to work with Conveno. This replaces your current version. Update?`
    : `${name} needs an update to work with Conveno. Update now?`;

/**
 * What each tool asks the first time it runs with Conveno, with the exact label to pick. The
 * labels are the tools' own: Codex's startup hook review (codex-rs tui startup_hooks_review.rs)
 * and Antigravity's command approval.
 */
export const FIRST_RUN_APPROVALS: Partial<Record<CliKind, string>> = {
  codex:
    'Codex: when it says "Hooks need review", choose "Review hooks" and trust only the ones that run `conveno hook codex`.',
};

export const ALL_SET = "You're all set";

/** After sign-in, on the first computer: there is nothing to link. */
export const FIRST_COMPUTER_TEXT =
  "You're signed in. This is your first computer. Set up Conveno on another one, then say yes here.";

/** After sign-in, when the person left without linking this computer. */
export const NOT_LINKED_TEXT =
  "You're signed in, but this computer isn't linked yet. Choose Other computers to link it.";

/** After sign-in on a computer that did not need linking, or whose state is not known yet. */
export const SIGNED_IN_TEXT = "You're signed in.";
