// What the host knows about the tool calls an ACP agent reports through `session/update`
// (reference/src/acp/docs/protocol/v1/prompt-turn.mdx, "Session updates"): the latest title,
// kind and raw input of each call, so a permission request that names only the call id can be
// judged, and a short line saying what the agent is doing, for the session's status.

/** The part of an ACP `SessionUpdate` this reads. Every other variant is ignored. */
export type UpdateLike =
  | {
      sessionUpdate: "tool_call" | "tool_call_update";
      toolCallId: string;
      title?: string | null;
      kind?: string | null;
      status?: string | null;
      rawInput?: unknown;
    }
  | { sessionUpdate: string };

/** Calls remembered at most; the oldest are dropped. */
const TOOLS_MAX = 1000;

export class ToolTracker {
  /** Tool calls seen in this session: their latest title, kind and raw input. */
  readonly tools = new Map<string, { title?: string; kind?: string; rawInput?: unknown }>();

  /** Feed one `session/update`. Returns a status line when the agent starts a tool call. */
  update(u: UpdateLike): string | undefined {
    if (u.sessionUpdate !== "tool_call" && u.sessionUpdate !== "tool_call_update") {
      return undefined;
    }
    const t = u as {
      toolCallId: string;
      title?: string | null;
      kind?: string | null;
      rawInput?: unknown;
    };
    const known = this.tools.get(t.toolCallId) ?? {};
    const next = {
      ...known,
      ...(t.title ? { title: t.title } : {}),
      ...(t.kind ? { kind: t.kind } : {}),
      ...(t.rawInput !== undefined && t.rawInput !== null ? { rawInput: t.rawInput } : {}),
    };
    this.tools.set(t.toolCallId, next);
    if (this.tools.size > TOOLS_MAX) {
      const first = this.tools.keys().next().value;
      if (first !== undefined) this.tools.delete(first);
    }
    return u.sessionUpdate === "tool_call" ? (next.title ?? next.kind ?? "tool") : undefined;
  }
}
