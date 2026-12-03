/** How the app names tools and sessions on screen. No Ink or React in here: the store uses it. */
import type { Session } from "@conveno/protocol";

export const TOOL_NAMES: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  grok: "Grok Build",
};

/** "Claude Code" for `claude`. An unknown id shows as it is. */
export const toolName = (cli: string): string => TOOL_NAMES[cli] ?? cli;

/** The tool a session runs in: "Antigravity app" for the desktop app, else `toolName`. */
export const sessionTool = (s: Pick<Session, "cli" | "variant">): string =>
  s.variant === "app" && s.cli === "antigravity" ? "Antigravity app" : toolName(s.cli);

/** The session's own name without the computer it runs on (`laptop:api-fix` is `api-fix`). */
export function shortName(name: string): string {
  const i = name.indexOf(":");
  return i >= 0 ? name.slice(i + 1) : name;
}

/** A session's tool and short name, where it must be clear which one is meant: `Codex (api-fix)`. */
export const sessionTitle = (s: Pick<Session, "cli" | "name" | "variant">): string =>
  `${sessionTool(s)} (${shortName(s.name)})`;

/**
 * What to call a session: its tool's name, and its short name too when another open session uses
 * the same tool (`Codex (api-fix)`).
 */
export function sessionLabel(
  s: Pick<Session, "id" | "cli" | "name" | "variant">,
  all: readonly Pick<Session, "id" | "cli">[],
): string {
  const twin = all.some((o) => o.id !== s.id && o.cli === s.cli);
  return twin ? sessionTitle(s) : sessionTool(s);
}
