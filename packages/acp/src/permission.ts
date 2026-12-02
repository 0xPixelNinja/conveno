// Answers to `session/request_permission` (reference/src/acp/docs/protocol/v1/tool-calls.mdx,
// "Requesting Permission"). A worker is denied what its access preset and allow list do not cover.

/** The option kinds of ACP's `PermissionOption`. */
export type PermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface PermissionAsk {
  toolCallId: string;
  /** From the request, or from the tool call this session already reported. */
  title?: string;
  kind?: string;
  options: readonly { optionId: string; name: string; kind: PermissionOptionKind | string }[];
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface PermissionDecision {
  allowed: boolean;
  outcome: PermissionOutcome;
  /** Why, for the worker's log and the note to the spawner. */
  reason: string;
}

/**
 * Decides one permission request. The default is `AllowListPolicy`; `signal` is aborted when the
 * prompt turn is cancelled.
 */
export interface PermissionPolicy {
  decide(ask: PermissionAsk, signal: AbortSignal): Promise<PermissionDecision>;
}

/**
 * Pick the option to answer with. Allowing uses `allow_once` only: `allow_always` would change the
 * CLI's own saved permissions, which is the user's call. Denying uses `reject_once`, and when the
 * agent offers none, `cancelled`, so no `reject_always` rule is saved either.
 */
export function answer(ask: PermissionAsk, allow: boolean): PermissionOutcome {
  const want: PermissionOptionKind = allow ? "allow_once" : "reject_once";
  const option = ask.options.find((o) => o.kind === want);
  return option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
}

/** The tools Conveno's own MCP server offers (server name `conveno`). */
const CONVENO_TOOLS = [
  "whoami",
  "list_sessions",
  "send",
  "inbox",
  "ack",
  "rename",
  "set_status",
  "become_lead",
  "orchestrate",
  "handoff",
  "spawn_session",
] as const;

const CONVENO_TOOL_TITLE = new RegExp(
  // The whole title, with an optional leading verb: `mcp_conveno_send` (Antigravity),
  // `Run mcp_conveno_whoami`, `mcp__conveno__send` (Claude's form), `conveno_send`,
  // `conveno/send`, `Tool: conveno.send`, `conveno: send`.
  `^(?:(?:running|run|calling|call|using|use|execute|invoke)\\s+)?(?:tool\\s*[:\\-]\\s*)?(?:mcp[_\\-.:/ ]{1,3})?conveno[_\\-.:/ ]{1,3}(${CONVENO_TOOLS.join("|")})$`,
  "i",
);

/** Kinds whose title is a command line or a path, so a title that looks like a tool name is not one. */
const COMMAND_OR_FILE_KINDS = new Set(["execute", "edit", "delete", "move"]);

/**
 * The Conveno tool a tool call is, or undefined. Only a call that names the whole tool counts, and
 * never one the agent reports as a command it runs or a file it changes: the title of such a call
 * is the command line or the path.
 */
export function convenoToolOf(call: {
  title?: string | null | undefined;
  kind?: string | null | undefined;
}): (typeof CONVENO_TOOLS)[number] | undefined {
  if (call.kind && COMMAND_OR_FILE_KINDS.has(call.kind)) return undefined;
  const m = CONVENO_TOOL_TITLE.exec((call.title ?? "").trim());
  return m ? (m[1]?.toLowerCase() as (typeof CONVENO_TOOLS)[number]) : undefined;
}

/** What a policy asks of a tool call: may the worker make it without asking anyone. */
export type AllowCheck = (call: {
  kind?: string | null | undefined;
  title?: string | null | undefined;
}) => boolean;

export class AllowListPolicy implements PermissionPolicy {
  constructor(private readonly allows: AllowCheck) {}

  async decide(ask: PermissionAsk, _signal?: AbortSignal): Promise<PermissionDecision> {
    const what = `${ask.title ?? "a tool call"} (${ask.kind ?? "other"})`;
    // Conveno's own tools are how a worker reports back: the allow list never limits them.
    const own = convenoToolOf(ask) !== undefined;
    if (own || this.allows({ kind: ask.kind, title: ask.title })) {
      const outcome = answer(ask, true);
      if (outcome.outcome === "selected") {
        return {
          allowed: true,
          outcome,
          reason: `allowed ${what} ${own ? "(a Conveno tool)" : "by the allow list"}`,
        };
      }
      return {
        allowed: false,
        outcome: answer(ask, false),
        reason: `denied ${what}: allowed by the allow list, but the agent offered no allow-once option`,
      };
    }
    return {
      allowed: false,
      outcome: answer(ask, false),
      reason: `denied ${what}: the allow list does not cover it`,
    };
  }
}
