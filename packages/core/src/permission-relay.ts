import type { HookContext } from "./adapter.js";
import { ownSession } from "./hook-delivery.js";

/**
 * Hook events that carry a tool permission request, by CLI. Only these may wait on the
 * orchestrator; every other hook keeps the short budget.
 */
export const PERMISSION_HOOK_EVENTS: Readonly<Record<string, string>> = {
  claude: "PermissionRequest",
  codex: "PermissionRequest",
};

export const isPermissionHook = (cli: string | undefined, event: string | undefined): boolean =>
  cli !== undefined && PERMISSION_HOOK_EVENTS[cli] === event;

/** How long the relay waits for the orchestrator before the CLI's own prompt takes over. */
export const PERMISSION_WAIT_MS = 80_000;
/** The whole hook process gives up here, a little after the wait. */
export const PERMISSION_HOOK_BUDGET_MS = 90_000;
/** The `timeout` written into a CLI's hook config, in seconds: longer than the hook's own budget. */
export const PERMISSION_HOOK_TIMEOUT_SECONDS = 100;
const POLL_MS = 500;

export interface PermissionCallInput {
  tool: string;
  command?: string;
  paths?: string[];
  description?: string;
  cwd?: string;
}

export type RelayDecision = "allow" | "deny";

/**
 * The hook output Claude Code and Codex read as a decision on a permission request:
 * `hookSpecificOutput.decision.behavior` is `allow` or `deny`, and a deny carries a reason for
 * the model. Claude Code: https://code.claude.com/docs/en/hooks#permissionrequest-decision-control.
 * Codex: https://developers.openai.com/codex/hooks (PermissionRequest).
 */
export function formatPermissionDecision(decision: RelayDecision, eventName: string): string {
  const body =
    decision === "allow"
      ? { behavior: "allow" }
      : {
          behavior: "deny",
          message:
            "The orchestrator denied this through Conveno. Do not retry it; ask the user or take another approach.",
        };
  return JSON.stringify({ hookSpecificOutput: { hookEventName: eventName, decision: body } });
}

export interface RelayOptions {
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Ask the orchestrator about one tool permission request and wait for the answer. Returns
 * `allow` or `deny` when the orchestrator (or the person) decided in time, and null for every
 * other outcome: relay off, call on the deny-list, no daemon, timeout, cancelled. Null means "do
 * not decide", so the CLI shows its own prompt. It never throws.
 *
 * On timeout the ticket is cancelled, so an answer that comes late cannot be mistaken for one
 * to a prompt that has already been handled.
 */
export async function relayPermission(
  ctx: HookContext,
  call: PermissionCallInput,
  opts: RelayOptions = {},
): Promise<RelayDecision | null> {
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const waitMs = opts.waitMs ?? PERMISSION_WAIT_MS;
  const pollMs = opts.pollMs ?? POLL_MS;
  try {
    const session = await ownSession(ctx);
    if (!session) return null;
    const res = await ctx.client["permission.request"]({
      sessionId: session.id,
      tool: call.tool,
      ...(call.command !== undefined ? { command: call.command.slice(0, 8_000) } : {}),
      ...(call.paths ? { paths: call.paths.slice(0, 50) } : {}),
      ...(call.description ? { description: call.description.slice(0, 1_000) } : {}),
      ...(call.cwd ? { cwd: call.cwd } : {}),
    });
    const ticket = res.ticket;
    if (!res.relay || !ticket) return null;
    const deadline = now() + waitMs;
    for (;;) {
      const { tickets } = await ctx.client["ticket.list"]({
        sessionId: session.id,
        ticketId: ticket.id,
        limit: 1,
      });
      const t = tickets[0];
      if (!t || t.status === "cancelled" || t.status === "expired") return null;
      if (t.status === "answered") {
        const answer = t.answer?.trim().toLowerCase();
        return answer === "allow" || answer === "deny" ? answer : null;
      }
      if (now() >= deadline) {
        await ctx.client["ticket.cancel"]({ sessionId: session.id, ticketId: ticket.id });
        return null;
      }
      await sleep(pollMs);
    }
  } catch {
    return null;
  }
}
