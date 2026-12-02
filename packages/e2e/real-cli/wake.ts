// Pure helpers for wake.mjs, the interactive idle-wake check: how to start each CLI in its
// interactive mode with a first prompt, how to read `list_sessions` and the hook timing log.
// Plain erasable TypeScript: wake.mjs loads it through Node's type stripping, and the unit tests
// import it directly.

import type { CliId } from "./clis.ts";

/**
 * The command that starts the CLI interactively and runs `prompt` as its first turn, so no key is
 * pressed after launch. Every form comes from the CLI's own `--help`:
 * - claude: `claude [options] [prompt]`; `--allowedTools=mcp__conveno` approves the Conveno tools
 *   (the `=` form, because the option takes a list and would swallow a prompt after it).
 * - codex: `codex [OPTIONS] [PROMPT]`; Conveno's tools are pre-approved by `conveno setup`. Its hooks
 *   run with an environment from `shell_environment_policy`, so `-c` passes the timing log there.
 * - copilot: `-i, --interactive <prompt>` starts interactive mode and runs the prompt.
 * - opencode: `--prompt <text>` (the TUI is the default command).
 * - antigravity: `-i` is `--prompt-interactive`: run an initial prompt, then continue the session.
 * - grok: `grok [OPTIONS] [PROMPT]...` is "Initial prompt for the interactive session"; `--trust`
 *   trusts the folder (its docs, hooks: "launching with --trust"), recorded in its folder-trust store.
 */
export function interactiveCommand(
  cli: CliId,
  prompt: string,
  cwd: string,
  hookLog?: string,
): [string, string[]] {
  switch (cli) {
    case "claude":
      return ["claude", [prompt, "--allowedTools=mcp__conveno"]];
    case "codex":
      // Codex starts its hooks with an environment built from its own policy, so the timing log
      // variable has to be named there (a TOML literal string, so no quote needs escaping).
      return [
        "codex",
        [
          ...(hookLog
            ? ["-c", `shell_environment_policy.set.CONVENO_HOOK_TIMING_LOG='${hookLog}'`]
            : []),
          prompt,
        ],
      ];
    case "copilot":
      return ["copilot", ["-i", prompt, "--allow-tool=conveno", "--no-ask-user", "--add-dir", cwd]];
    case "opencode":
      return ["opencode", ["--prompt", prompt]];
    case "antigravity":
      return ["agy", ["-i", prompt]];
    case "grok":
      return ["grok", [prompt, "--no-memory", "--trust"]];
  }
}

export interface ListedSession {
  name: string;
  cli: string;
  repo: string;
  /** The daemon's raw word: `idle` or `busy`. */
  status: string;
}

/** Rows of the `list_sessions` tool's table (`NAME CLI REPO ... STATUS ORCH ...`). */
export function parseSessionTable(text: string): ListedSession[] {
  const lines = text.split(/\r?\n/);
  const headIdx = lines.findIndex((l) => /^NAME\s+CLI\s+REPO\b/.test(l));
  if (headIdx < 0) return [];
  const head = lines[headIdx] ?? "";
  const statusAt = head.indexOf("STATUS");
  const out: ListedSession[] = [];
  for (const line of lines.slice(headIdx + 1)) {
    if (line.trim() === "") continue;
    const [name, cli, repo] = line.trim().split(/\s+/);
    const status = line.slice(statusAt).trim().split(/\s+/)[0];
    if (name && cli && repo && status) out.push({ name, cli, repo, status });
  }
  return out;
}

export interface HookTiming {
  at: string;
  cli: string;
  event: string;
  ms: number;
  procMs?: number;
  timedOut: boolean;
}

/** Lines written by `CONVENO_HOOK_TIMING_LOG` (see packages/cli/src/hook.ts). Bad lines are skipped. */
export function parseHookLog(text: string): HookTiming[] {
  const out: HookTiming[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+) cli=(\S+) event=(\S+) ms=(\d+)(?: proc_ms=(\d+))? timeout=(yes|no)$/.exec(
      line.trim(),
    );
    if (!m) continue;
    out.push({
      at: m[1] as string,
      cli: m[2] as string,
      event: m[3] as string,
      ms: Number(m[4]),
      ...(m[5] === undefined ? {} : { procMs: Number(m[5]) }),
      timedOut: m[6] === "yes",
    });
  }
  return out;
}

export interface HookSummary {
  event: string;
  runs: number;
  maxMs: number;
  maxProcMs: number;
  timeouts: number;
}

/** Per event: how many runs, the slowest run and how many ran past the limit. */
export function summarizeHooks(entries: HookTiming[]): HookSummary[] {
  const by = new Map<string, HookSummary>();
  for (const e of entries) {
    const s = by.get(e.event) ?? { event: e.event, runs: 0, maxMs: 0, maxProcMs: 0, timeouts: 0 };
    s.runs++;
    s.maxMs = Math.max(s.maxMs, e.ms);
    s.maxProcMs = Math.max(s.maxProcMs, e.procMs ?? 0);
    if (e.timedOut) s.timeouts++;
    by.set(e.event, s);
  }
  return [...by.values()].sort((a, b) => b.maxMs - a.maxMs);
}

/** A hook run is an outlier when it timed out or took at least `slowMs` (default: 1 s of the 2 s limit). */
export function hookOutliers(entries: HookTiming[], slowMs = 1_000): HookTiming[] {
  return entries.filter((e) => e.timedOut || e.ms >= slowMs);
}

/** `1234` -> `1.2s`; undefined -> `-`. */
export const secs = (ms: number | undefined): string =>
  ms === undefined ? "-" : `${(ms / 1000).toFixed(1)}s`;
