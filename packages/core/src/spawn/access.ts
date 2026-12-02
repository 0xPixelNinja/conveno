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

/** Env vars cannot be huge; a config blob past this is not one of ours. */
export const MAX_ENV_VALUE_CHARS = 8000;
export const MAX_ENV_ENTRIES = 16;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The env an agent process gets for a preset. `ours` is the CLI's `accessEnv(access)`; `parent` is
 * the spawner's environment. When the user already sets one of our variables as inline JSON config
 * (OpenCode's OPENCODE_CONFIG_CONTENT), our `permission` keys go on top of theirs and the rest of
 * theirs stays. A value that is not JSON is left alone, and ours is not added. `note` is one line
 * for the worker's log; it never holds the user's value.
 */
export function resolveAccessEnv(
  ours: Record<string, string> | undefined,
  parent: Readonly<Record<string, string | undefined>>,
): { env?: Record<string, string>; note?: string } {
  if (!ours) return {};
  const env: Record<string, string> = {};
  const notes: string[] = [];
  for (const [key, value] of Object.entries(ours)) {
    const mine = JSON.parse(value) as { permission?: Record<string, string> };
    const theirs = parent[key];
    let merged = value;
    if (theirs !== undefined && theirs !== "") {
      let user: unknown;
      try {
        user = JSON.parse(theirs);
      } catch {
        user = undefined;
      }
      if (!isObject(user) || (user.permission !== undefined && !isObject(user.permission))) {
        notes.push(
          `access env: ${key} not set; the existing value is not a JSON object with an object permission`,
        );
        continue;
      }
      merged = JSON.stringify({
        ...user,
        permission: {
          ...(user.permission as Record<string, unknown> | undefined),
          ...mine.permission,
        },
      });
    }
    if (merged.length > MAX_ENV_VALUE_CHARS) {
      notes.push(`access env: ${key} not set; the merged value is too long`);
      continue;
    }
    env[key] = merged;
    const perms = mine.permission
      ? ` (permission ${Object.entries(mine.permission)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ")})`
      : "";
    notes.push(`access env: ${key}${perms}`);
  }
  return {
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
  };
}
