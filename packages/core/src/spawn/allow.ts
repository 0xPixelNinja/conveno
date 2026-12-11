// The permission policy of a helper Conveno drives over ACP. By default a helper may do anything
// (`*`); a narrowing list from the person or the starting session limits it to the kinds named, and
// `session/request_permission` for anything else is denied.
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

/** One allow rule: a tool kind (or `*` for any), and optionally a glob on the tool call's title. */
export interface AllowRule {
  kind: AcpToolKind | "*";
  /** `*` matches any run of characters. Absent: any title. */
  title?: string;
}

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
