// The CLIs the real-CLI check drives: how to run each one non-interactively with one prompt, and how
// to tell from its output that it is not signed in. Plain erasable TypeScript: run.mjs loads it
// through Node's type stripping, and the unit tests import it directly.
//
// Every flag below comes from the CLI's own `--help` or its official docs. Sign-in is never read
// from a credential file: a CLI that is not signed in says so in its output, and that output is
// matched here.

export const CLI_IDS = ["claude", "opencode", "codex", "copilot", "antigravity", "grok"] as const;
export type CliId = (typeof CLI_IDS)[number];

/** The program to run for each CLI. Antigravity's is `agy`. */
export const BIN: Record<CliId, string> = {
  claude: "claude",
  opencode: "opencode",
  codex: "codex",
  copilot: "copilot",
  antigravity: "agy",
  grok: "grok",
};

export const LABEL: Record<CliId, string> = {
  claude: "Claude Code",
  opencode: "OpenCode",
  codex: "Codex",
  copilot: "GitHub Copilot CLI",
  antigravity: "Antigravity (agy)",
  grok: "Grok Build",
};

/** Words `conveno doctor` may use for a CLI. Any one of them counts. */
export const DOCTOR_WORDS: Record<CliId, string[]> = {
  claude: ["claude"],
  opencode: ["opencode"],
  codex: ["codex"],
  copilot: ["copilot"],
  antigravity: ["antigravity", "agy"],
  grok: ["grok"],
};

/** Accepts the conveno ids and the program name `agy`. Unknown names are returned apart. */
export function parseCliList(list: string): { ids: CliId[]; unknown: string[] } {
  const ids: CliId[] = [];
  const unknown: string[] = [];
  for (const raw of list.split(",")) {
    const name = raw.trim().toLowerCase();
    if (name === "") continue;
    const id = name === "agy" ? "antigravity" : name;
    if ((CLI_IDS as readonly string[]).includes(id)) {
      if (!ids.includes(id as CliId)) ids.push(id as CliId);
    } else unknown.push(name);
  }
  return { ids, unknown };
}

export interface OneShotOptions {
  /** The agent may run `sleep` (Claude Code only; the other runs hold a turn open with tool calls). */
  canSleep?: boolean;
  /** The folder the run starts in, for CLIs that must be told to trust it. */
  cwd?: string;
}

/**
 * The command that runs one prompt and exits, with just enough approval for the Conveno tools.
 * - claude: -p, --output-format, --allowedTools (Claude Code CLI reference).
 * - opencode: `opencode run <message>`.
 * - codex: `codex exec`; `conveno init` writes default_tools_approval_mode for its Conveno server.
 * - copilot: -p runs one prompt; -s prints only the answer; `--allow-tool=conveno` approves every
 *   tool of the MCP server named conveno (`copilot help permissions`); --no-ask-user stops it from
 *   waiting for an answer; --add-dir trusts the test folder.
 * - antigravity: -p / --print runs one prompt. `conveno init` adds the `mcp(conveno/*)` rule.
 * - grok: -p / --single prints the answer and exits. `conveno init` adds the MCPTool rule.
 *   --max-turns bounds the run and --no-memory keeps the test out of its cross-session memory.
 */
export function oneShot(cli: CliId, prompt: string, o: OneShotOptions = {}): [string, string[]] {
  switch (cli) {
    case "claude": {
      const allowed = ["mcp__conveno", ...(o.canSleep ? ["Bash(sleep *)"] : [])].join(",");
      return ["claude", ["-p", prompt, "--output-format", "json", "--allowedTools", allowed]];
    }
    case "opencode":
      return ["opencode", ["run", prompt]];
    case "codex":
      return ["codex", ["exec", "--skip-git-repo-check", prompt]];
    case "copilot":
      return [
        "copilot",
        [
          "-p",
          prompt,
          "-s",
          "--allow-tool=conveno",
          "--no-ask-user",
          ...(o.cwd ? ["--add-dir", o.cwd] : []),
        ],
      ];
    case "antigravity":
      return ["agy", ["-p", prompt]];
    case "grok":
      return ["grok", ["-p", prompt, "--max-turns", "12", "--no-memory"]];
  }
}

/** What each CLI prints when it is not signed in, taken from a run of the real CLI without a login. */
const SIGNED_OUT: Record<CliId, RegExp> = {
  // `claude -p` returns JSON with is_error and result "Not logged in · Please run /login".
  claude: /not logged in|please run \/login|invalid api key|oauth token has expired/i,
  // `codex exec` retries and ends with "401 Unauthorized: Missing bearer or basic authentication".
  codex: /not logged in|401 unauthorized|missing bearer or basic|codex login/i,
  // "Error: No authentication information found."
  copilot: /no authentication information found|copilot login|not authenticated/i,
  // "Error: Not signed in. To authenticate without a browser, run: grok login --device-code"
  grok: /not signed in|grok login/i,
  // "Authentication required. Please visit the URL to log in:" and then it waits for a code.
  antigravity: /authentication required|waiting for authentication|visit the url to log in/i,
  // Best effort: OpenCode 2.x says to connect a provider; not seen on a machine without a login.
  opencode:
    /not (logged|signed) in|authentication required|opencode auth login|\/connect|no (api key|credentials)|no providers? (configured|connected)|unauthori[sz]ed/i,
};

/** Output that settles the question at once, so a CLI that waits for a browser login is stopped early. */
export const ABORT_ON: Partial<Record<CliId, RegExp>> = {
  antigravity: SIGNED_OUT.antigravity,
  codex: /401 unauthorized|missing bearer or basic/i,
};

export interface RunResult {
  code: number | null;
  out: string;
  err: string;
  timedOut?: boolean;
  aborted?: boolean;
}

/** The agent's reply. Claude Code with --output-format json carries it in `result`. */
export function replyText(cli: CliId, res: Pick<RunResult, "out">): string {
  if (cli !== "claude") return res.out;
  try {
    return String((JSON.parse(res.out) as { result?: unknown }).result ?? res.out);
  } catch {
    return res.out;
  }
}

/**
 * Why a failed run looks like "not signed in", or null. A run that succeeded is never reported.
 * The answer is the first matching line of the output, never the contents of any file.
 */
export function signedOutReason(cli: CliId, res: RunResult): string | null {
  const failed = res.code !== 0 || res.timedOut === true || res.aborted === true;
  if (!failed) return null;
  const hay = `${replyText(cli, res)}\n${res.err}\n${res.out}`;
  const line = hay.split(/\r?\n/).find((l) => SIGNED_OUT[cli].test(l));
  return line ? line.trim().slice(0, 160) : null;
}
