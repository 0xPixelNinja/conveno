// Answers to `session/request_permission` (reference/src/acp/docs/protocol/v1/tool-calls.mdx,
// "Requesting Permission"). Nobody watches a worker Conveno drives, so the default answer is no.
import { type AllowRule, isAllowed } from "@conveno/core";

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
 * Decides one permission request. The default is `AllowListPolicy`. A policy that asks a person
 * (for example a ticket relayed to the owner's phone) plugs in here: it may take as long as it
 * needs, and gets `signal` aborted when the prompt turn is cancelled.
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

export class AllowListPolicy implements PermissionPolicy {
  constructor(private readonly rules: readonly AllowRule[]) {}

  async decide(ask: PermissionAsk, _signal?: AbortSignal): Promise<PermissionDecision> {
    const what = `${ask.title ?? "a tool call"} (${ask.kind ?? "other"})`;
    if (isAllowed(this.rules, { kind: ask.kind, title: ask.title })) {
      const outcome = answer(ask, true);
      if (outcome.outcome === "selected") {
        return { allowed: true, outcome, reason: `allowed ${what} by --allow` };
      }
      return {
        allowed: false,
        outcome: answer(ask, false),
        reason: `denied ${what}: allowed by --allow, but the agent offered no allow-once option`,
      };
    }
    return {
      allowed: false,
      outcome: answer(ask, false),
      reason: `denied ${what}: nobody watches this worker, and --allow does not cover it`,
    };
  }
}
