// The permission policy of a worker Conveno drives over ACP. Nobody watches such a worker, so a
// `session/request_permission` is denied unless the spawner allowed that kind of tool call.
// Tool kinds are ACP's `ToolKind` (reference/src/acp/docs/protocol/v1/tool-calls.mdx).

export const ACP_TOOL_KINDS = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
] as const;
export type AcpToolKind = (typeof ACP_TOOL_KINDS)[number];

/**
 * Kinds an agent may allow for a worker it spawns. They read and change nothing outside the agent's
 * own reasoning. Anything wider needs the owner's `conveno spawn --allow`.
 */
export const AGENT_ALLOWABLE_KINDS: readonly AcpToolKind[] = ["read", "search", "think"];

/** One allow rule: a tool kind (or `*` for any), and optionally a glob on the tool call's title. */
export interface AllowRule {
  kind: AcpToolKind | "*";
  /** `*` matches any run of characters. Absent: any title. */
  title?: string;
}

export type AllowParse = { ok: true; rules: AllowRule[] } | { ok: false; message: string };

const MAX_RULES = 32;

/**
 * Parse `--allow` patterns: comma separated, each `<kind>` or `<kind>:<title glob>`, where kind is
 * an ACP tool kind or `*`. Examples: `read,search`, `execute:npm test*`, `*`.
 */
export function parseAllowPatterns(input: readonly string[]): AllowParse {
  const rules: AllowRule[] = [];
  for (const raw of input.flatMap((s) => s.split(","))) {
    const item = raw.trim();
    if (item === "") continue;
    const colon = item.indexOf(":");
    const kind = (colon === -1 ? item : item.slice(0, colon)).trim();
    const title = colon === -1 ? undefined : item.slice(colon + 1).trim();
    if (kind !== "*" && !(ACP_TOOL_KINDS as readonly string[]).includes(kind)) {
      return {
        ok: false,
        message: `"${kind}" is not a tool kind. Use one of: ${ACP_TOOL_KINDS.join(", ")}, or *.`,
      };
    }
    if (title === "") return { ok: false, message: `"${item}" has an empty title pattern.` };
    rules.push({ kind: kind as AllowRule["kind"], ...(title !== undefined ? { title } : {}) });
  }
  if (rules.length > MAX_RULES) {
    return { ok: false, message: `At most ${MAX_RULES} allow patterns.` };
  }
  return { ok: true, rules };
}

/** Patterns an agent may not grant: any rule whose kind is outside `AGENT_ALLOWABLE_KINDS`. */
export function beyondAgentReach(rules: readonly AllowRule[]): AllowRule[] {
  return rules.filter(
    (r) => r.kind === "*" || !(AGENT_ALLOWABLE_KINDS as readonly string[]).includes(r.kind),
  );
}

export const formatAllowRule = (r: AllowRule): string =>
  r.title === undefined ? r.kind : `${r.kind}:${r.title}`;

function globMatch(glob: string, text: string): boolean {
  const re = new RegExp(
    `^${glob
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
    "s",
  );
  return re.test(text);
}

/** Does any rule allow a tool call of this kind and title? A call with no kind is `other`. */
export function isAllowed(
  rules: readonly AllowRule[],
  call: { kind?: string | null | undefined; title?: string | null | undefined },
): boolean {
  const kind = call.kind ?? "other";
  const title = call.title ?? "";
  return rules.some(
    (r) =>
      (r.kind === "*" || r.kind === kind) && (r.title === undefined || globMatch(r.title, title)),
  );
}
