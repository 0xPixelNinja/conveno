// Access presets for a worker Conveno drives over ACP: what it may do without asking. Kinds that a
// preset does not cover (execute, delete, switch_mode, other) are not "allowed" here; the host
// turns that into a question for the spawner.
import { type AllowRule, isAllowed } from "./allow.js";

export const WORKER_ACCESS = ["read", "edit", "full"] as const;
export type WorkerAccess = (typeof WORKER_ACCESS)[number];
export const DEFAULT_WORKER_ACCESS: WorkerAccess = "edit";

export function parseWorkerAccess(s: string): WorkerAccess | undefined {
  const v = s.trim().toLowerCase();
  return (WORKER_ACCESS as readonly string[]).includes(v) ? (v as WorkerAccess) : undefined;
}

const READ_KINDS = ["read", "search", "think"] as const;
const EDIT_KINDS = [...READ_KINDS, "edit", "move", "fetch"] as const;

/** The allow rules a preset stands for. */
export function accessRules(access: WorkerAccess): AllowRule[] {
  if (access === "full") return [{ kind: "*" }];
  return (access === "read" ? READ_KINDS : EDIT_KINDS).map((kind) => ({ kind }));
}

const SAFE_READ_COMMANDS = new Set(
  [
    "ls",
    "dir",
    "pwd",
    "cat",
    "type",
    "head",
    "tail",
    "wc",
    "tree",
    "stat",
    "Get-ChildItem",
    "gci",
    "Get-Content",
    "Get-Item",
    "Get-Location",
    "Test-Path",
    "Resolve-Path",
  ].map((c) => c.toLowerCase()),
);

const MAX_COMMAND_CHARS = 500;
const TITLE_VERB = /^(?:execute|executing|run|running|command|shell)\b:?\s+/i;
const SHELL_WRAPPER = /^(?:cmd\s+\/c|powershell\s+-command|pwsh\s+-c|bash\s+-lc|sh\s+-c)\s+/i;

/**
 * Is the whole title one simple read-only command, such as `ls -la` or `bash -lc "cat a.txt"`?
 * Anything that chains, redirects, pipes or substitutes is not.
 */
export function isSafeReadCommand(title: string): boolean {
  if (title.length > MAX_COMMAND_CHARS) return false;
  let inner = title.trim();
  // Grok titles a shell call "Execute `cmd`": drop the verb, then the backticks around the command.
  inner = inner.replace(TITLE_VERB, "");
  // Some agents show a command as inline code: `ls -la`.
  if (/^`[^`]+`$/.test(inner)) inner = inner.slice(1, -1).trim();
  // Chaining, pipes, redirects, substitution, and PowerShell subexpressions such as `(Remove-Item x)`.
  if (/[;&|><`()\n\r]/.test(inner) || inner.includes("${")) return false;
  if (/-exec/i.test(inner)) return false;
  const wrapper = SHELL_WRAPPER.exec(inner);
  if (wrapper) {
    inner = inner.slice(wrapper[0].length).trim();
    const q = inner[0];
    if ((q === '"' || q === "'") && inner.length >= 2 && inner.endsWith(q)) {
      inner = inner.slice(1, -1).trim();
    }
  }
  const first = inner.split(/\s+/)[0] ?? "";
  return SAFE_READ_COMMANDS.has(first.toLowerCase());
}

/** May a worker with this access, plus any `--allow` rules, make this tool call without asking? */
export function accessAllows(
  access: WorkerAccess,
  extra: readonly AllowRule[],
  call: { kind?: string | null | undefined; title?: string | null | undefined },
): boolean {
  if (access === "full") return true;
  return (
    isAllowed([...accessRules(access), ...extra], call) ||
    (call.kind === "execute" && isSafeReadCommand(call.title ?? ""))
  );
}
