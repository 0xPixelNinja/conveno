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
 * - claude: -p, --output-format stream-json (needs --verbose; events arrive as they happen, so a run
 *   that times out still leaves its tool calls to read), --allowedTools (Claude Code CLI reference).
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
      return [
        "claude",
        ["-p", prompt, "--output-format", "stream-json", "--verbose", "--allowedTools", allowed],
      ];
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

/**
 * Output that says the CLI cannot be tested here for a reason that is not Conveno's: its
 * organization turns the Conveno MCP server off. Unlike a sign-in failure, this can show up in a
 * run that still exits 0, so it is checked whatever the exit code.
 */
const BLOCKED: Partial<Record<CliId, RegExp>> = {
  // "Third-party MCP servers are disabled by your organization's Copilot policy"
  copilot:
    /third-party mcp servers are disabled|mcp servers? (is|are) (disabled|blocked) by your organi[sz]ation/i,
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

/** The JSON objects among the lines of Claude Code's stream-json output. */
function claudeEvents(out: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === "object") events.push(v as Record<string, unknown>);
    } catch {
      // A half-written last line of a killed run.
    }
  }
  return events;
}

/**
 * The agent's reply. Claude Code's stream-json output ends with a `result` event; without one
 * (a killed run) there is no reply.
 */
export function replyText(cli: CliId, res: Pick<RunResult, "out">): string {
  if (cli !== "claude") return res.out;
  const events = claudeEvents(res.out);
  const last = events.filter((e) => e.type === "result").pop();
  if (last) return String(last.result ?? "");
  return events.length > 0 ? "" : res.out;
}

/**
 * What a run did, short enough for a report: for Claude Code its tool calls and their results in
 * order, for the others the end of the output.
 */
export function traceText(cli: CliId, res: Pick<RunResult, "out" | "err">, max = 3000): string {
  if (cli !== "claude") return `${res.out}\n${res.err}`.trim().slice(-max);
  const lines: string[] = [];
  const cut = (t: unknown, n: number) => String(t).replace(/\s+/g, " ").slice(0, n);
  for (const e of claudeEvents(res.out)) {
    const content = (e.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) {
      if (e.type === "result") lines.push(`result ${String(e.subtype)}: ${cut(e.result, 200)}`);
      continue;
    }
    for (const c of content as Record<string, unknown>[]) {
      if (c.type === "tool_use")
        lines.push(`call ${String(c.name)} ${cut(JSON.stringify(c.input), 120)}`);
      else if (c.type === "tool_result") lines.push(`  -> ${cut(JSON.stringify(c.content), 160)}`);
      else if (c.type === "text" && e.type === "assistant") lines.push(`say ${cut(c.text, 200)}`);
    }
  }
  const body = lines.join("\n");
  const err = res.err.trim();
  return `${body}${err ? `\nstderr: ${err.slice(-300)}` : ""}`.trim().slice(-max);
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

/** Why the CLI's organization blocks Conveno's MCP server, or null. The first matching line of the output. */
export function blockedReason(cli: CliId, res: Pick<RunResult, "out" | "err">): string | null {
  const re = BLOCKED[cli];
  if (!re) return null;
  const line = `${res.err}\n${res.out}`.split(/\r?\n/).find((l) => re.test(l));
  return line ? line.trim().slice(0, 160) : null;
}

/**
 * Does a `--steps` / `--skip` entry name this step? An entry is the whole id (`pair-copilot-claude`),
 * its group (`pair`, `auto`, `acp`) or its CLI (`copilot`, the sender of a pair step).
 */
export function stepMatches(entry: string, id: string): boolean {
  const [group, cli] = id.split("-");
  const lower = entry.trim().toLowerCase();
  const e = lower === "agy" ? "antigravity" : lower;
  return e === id || e === group || e === cli;
}

/** Entries of a `--steps` / `--skip` list that name no step in `ids`. */
export function unknownStepEntries(list: string[], ids: string[]): string[] {
  return list.filter((e) => !ids.some((id) => stepMatches(e, id)));
}

/** Split a comma list and drop the empty entries. */
export const splitList = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
