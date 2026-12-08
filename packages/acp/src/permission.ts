// Answers to `session/request_permission` (reference/src/acp/docs/protocol/v1/tool-calls.mdx,
// "Requesting Permission"). A helper is denied what its access preset and allow list do not cover.

import { OWNER_SESSION_ID } from "@conveno/protocol";

/** The option kinds of ACP's `PermissionOption`. */
type PermissionOptionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface PermissionAsk {
  toolCallId: string;
  /** From the request, or from the tool call this session already reported. */
  title?: string;
  kind?: string;
  /** The call's `rawInput`, from the request or the tool call this session already reported. */
  rawInput?: unknown;
  options: readonly { optionId: string; name: string; kind: PermissionOptionKind | string }[];
}

export type PermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface PermissionDecision {
  allowed: boolean;
  outcome: PermissionOutcome;
  /** Why, for the helper's log and the note to the spawner. */
  reason: string;
  /** For a denial: the short why for the note to the spawner ("denied by lead", "no answer in 60 s"). */
  why?: string;
}

/**
 * Decides one permission request. The default is `AskSpawnerPolicy` over an `AllowListPolicy` whose predicate is `accessAllows(spec.access, call)`; `signal` is aborted when the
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
  const candidates = ask.options.filter((o) => o.kind === want);
  // Codex offers two reject_once options: "No, continue without running it" and "No, and tell Codex
  // what to do differently", which aborts the whole turn. A denial should only refuse the call.
  const option = allow
    ? candidates[0]
    : (candidates.find((o) => {
        const text = `${o.optionId} ${o.name}`;
        return /decline|continue/i.test(text) && !/cancel|abort|differently/i.test(text);
      }) ?? candidates[0]);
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
  "answer_permission",
  "message_status",
] as const;

const CONVENO_TOOL_TITLE = new RegExp(
  // The whole title, with an optional leading verb: `mcp_conveno_send` (Antigravity),
  // `Run mcp_conveno_whoami`, `mcp__conveno__send` (Claude's form), `conveno_send`,
  // `conveno/send`, `Tool: conveno.send`, `conveno: send`.
  `^(?:(?:running|run|calling|call|using|use|execute|invoke)\\s+)?(?:tool\\s*[:\\-]\\s*)?(?:mcp[_\\-.:/ ]{1,3})?conveno[_\\-.:/ ]{1,3}(${CONVENO_TOOLS.join("|")})$`,
  "i",
);

/** The hidden subcommand that starts Antigravity's idle-wake relay (`RELAY_SUBCOMMAND` of its adapter). */
const RELAY_SUBCOMMAND = "agy-relay";

/** One word of a command line: quoted (no quote, `$` or backtick inside), or bare without shell metacharacters. */
const WORD = String.raw`"[^"'\r\n$\`]+"|'[^"'\r\n$\`]+'|[^\s"'\r\n$\`&|;<>()^%!*?{}]+`;
const unquote = (w: string): string => (/^["']/.test(w) ? w.slice(1, -1) : w);
const baseName = (w: string): string => unquote(w).split(/[\\/]/).pop() ?? "";

const RELAY_TITLE = new RegExp(
  // An optional verb and wrapping backticks, a PowerShell `& `, one or two words, `agy-relay`.
  `^(?:(?:running|run|calling|call|using|use|execute|invoke)\\s+)?(\`?)(?:&\\s+)?(${WORD})(?:\\s+(${WORD}))?\\s+${RELAY_SUBCOMMAND}\\1$`,
  "i",
);

/**
 * Is this execute call exactly Conveno's relay command: `conveno agy-relay`, with a path, a
 * `.cmd`, `.exe` or `.ps1` ending, or `node <path>/bin.js agy-relay`, and nothing chained after it.
 */
export function isRelayCommand(call: {
  title?: string | null | undefined;
  kind?: string | null | undefined;
}): boolean {
  if (call.kind !== "execute") return false;
  const m = RELAY_TITLE.exec((call.title ?? "").trim());
  if (!m) return false;
  const first = m[2] ?? "";
  const second = m[3];
  if (second === undefined) return /^conveno(?:\.(?:cmd|exe|ps1))?$/i.test(baseName(first));
  return /^node(?:\.exe)?$/i.test(baseName(first)) && /^bin\.js$/i.test(baseName(second));
}

/** Kinds whose title is a command line or a path, so a title that looks like a tool name is not one. */
const COMMAND_OR_FILE_KINDS = new Set(["execute", "edit", "delete", "move"]);

/** The server name Conveno gives its MCP server, in the agent's config and in `session/new`. */
const CONVENO_SERVER = "conveno";

/**
 * The MCP server and tool a call names in its `rawInput`, or undefined. Antigravity (1.5.26 and
 * later) reports every MCP call as its `call_mcp_tool` tool, titled `MCP Tool <tool>` with kind
 * `execute`, and `rawInput` `{ ServerName, ToolName, Arguments }`.
 */
function mcpCallOf(rawInput: unknown): { server: string; tool: string } | undefined {
  if (typeof rawInput !== "object" || rawInput === null) return undefined;
  const { ServerName: server, ToolName: tool } = rawInput as Record<string, unknown>;
  return typeof server === "string" && typeof tool === "string" ? { server, tool } : undefined;
}

const isConvenoTool = (name: string): name is (typeof CONVENO_TOOLS)[number] =>
  (CONVENO_TOOLS as readonly string[]).includes(name);

/**
 * The Conveno tool a tool call is, or undefined. Only a call that names the whole tool counts, and
 * never one the agent reports as a command it runs or a file it changes: the title of such a call
 * is the command line or the path. When `rawInput` names the MCP server, that decides: only
 * Conveno's server counts, so another server's `send` or `inbox` is never taken for Conveno's.
 */
export function convenoToolOf(call: {
  title?: string | null | undefined;
  kind?: string | null | undefined;
  rawInput?: unknown;
}): (typeof CONVENO_TOOLS)[number] | undefined {
  const title = (call.title ?? "").trim();
  const mcp = mcpCallOf(call.rawInput);
  if (mcp) {
    if (mcp.server !== CONVENO_SERVER || !isConvenoTool(mcp.tool)) return undefined;
    // The title must be about the same tool: Antigravity's `MCP Tool <tool>`, or one of the forms below.
    const sameTool =
      title === "" ||
      title.toLowerCase() === `mcp tool ${mcp.tool}` ||
      CONVENO_TOOL_TITLE.exec(title)?.[1]?.toLowerCase() === mcp.tool;
    return sameTool ? mcp.tool : undefined;
  }
  if (call.kind && COMMAND_OR_FILE_KINDS.has(call.kind)) return undefined;
  const m = CONVENO_TOOL_TITLE.exec(title);
  return m ? (m[1]?.toLowerCase() as (typeof CONVENO_TOOLS)[number]) : undefined;
}

/** What a policy asks of a tool call: may the helper make it without asking anyone. */
export type AllowCheck = (call: {
  kind?: string | null | undefined;
  title?: string | null | undefined;
}) => boolean;

export class AllowListPolicy implements PermissionPolicy {
  constructor(private readonly allows: AllowCheck) {}

  async decide(ask: PermissionAsk, _signal?: AbortSignal): Promise<PermissionDecision> {
    const what = `${ask.title ?? "a tool call"} (${ask.kind ?? "other"})`;
    // Conveno's own tools are how a helper reports back: the allow list never limits them.
    const own = convenoToolOf(ask) !== undefined || isRelayCommand(ask);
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

/**
 * How long a helper waits for a person to answer a permission request or question, unless told
 * otherwise: 30 minutes, so someone away from the screen still finds it.
 */
export const ASK_TIMEOUT_MS = 1_800_000;

/** "45 s", "2 min". */
const waitText = (ms: number): string =>
  ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} min` : `${Math.round(ms / 1000)} s`;

export interface AskSpawnerDeps {
  /** Ask the spawner (the daemon's `permission.ask`). Resolves when it answers or the time is up. */
  ask(p: {
    title?: string;
    kind?: string;
    timeoutMs: number;
    unanswered: "deny" | "allow";
  }): Promise<{
    answer: "allow_once" | "allow_always" | "deny" | "unanswered" | "worker_offline" | "no_spawner";
    /** Who answered: the person (the owner's id) or the spawner, when the user lets it. */
    by?: string;
  }>;
  /** The spawner's name, for the reason when the spawner (not the person) answered. */
  spawnerName: string;
  /** What happens when nobody answers. */
  unanswered: "deny" | "allow";
  timeoutMs?: number;
  /** Show or clear "waiting for permission" while the spawner is asked. */
  waiting?(title: string | null): void | Promise<void>;
  /** The turn was cancelled while the person was asked: take the request off their screen. */
  cancelled?(): void | Promise<void>;
  log?(line: string): void;
}

/**
 * What the inner policy denies goes to the person through the daemon, which shows it on Conveno's
 * screen (and tells the spawner only when the user lets the lead answer). The answer decides; with
 * no answer in time, `unanswered` does. "Always" is remembered for this policy's lifetime, per kind and exact
 * title. The agent only ever gets allow-once or reject-once (see `answer`).
 */
export class AskSpawnerPolicy implements PermissionPolicy {
  private readonly always = new Set<string>();

  constructor(
    private readonly inner: PermissionPolicy,
    private readonly deps: AskSpawnerDeps,
  ) {}

  async decide(ask: PermissionAsk, signal: AbortSignal): Promise<PermissionDecision> {
    const first = await this.inner.decide(ask, signal);
    if (first.allowed) return first;
    const what = `${ask.title ?? "a tool call"} (${ask.kind ?? "other"})`;
    const key = ask.title === undefined ? undefined : `${ask.kind ?? ""}\0${ask.title}`;
    if (key !== undefined && this.always.has(key)) {
      return this.allow(ask, what, `allowed ${what}: always allowed earlier`);
    }
    const { deps } = this;
    const timeoutMs = deps.timeoutMs ?? ASK_TIMEOUT_MS;
    await deps.waiting?.(ask.title ?? what);
    let reply: Awaited<ReturnType<AskSpawnerDeps["ask"]>> | null;
    try {
      reply = await Promise.race([
        deps
          .ask({
            ...(ask.title !== undefined ? { title: ask.title.slice(0, 500) } : {}),
            ...(ask.kind !== undefined ? { kind: ask.kind.slice(0, 100) } : {}),
            timeoutMs,
            unanswered: deps.unanswered,
          })
          .catch((e: unknown) => {
            deps.log?.(`could not ask the spawner: ${e instanceof Error ? e.message : String(e)}`);
            return { answer: "no_spawner" as const };
          }),
        new Promise<null>((r) => {
          if (signal.aborted) r(null);
          else signal.addEventListener("abort", () => r(null), { once: true });
        }),
      ]);
    } finally {
      await deps.waiting?.(null);
    }
    if (reply === null) {
      await Promise.resolve(deps.cancelled?.()).catch(() => undefined);
      return { allowed: false, outcome: { outcome: "cancelled" }, reason: `cancelled ${what}` };
    }
    const by = reply.by === OWNER_SESSION_ID ? "the user" : deps.spawnerName;
    switch (reply.answer) {
      case "allow_once":
        return this.allow(ask, what, `allowed ${what}: ${by} said yes`);
      case "allow_always":
        if (key !== undefined) this.always.add(key);
        return this.allow(ask, what, `allowed ${what}: ${by} said always`);
      case "deny":
        return this.deny(ask, what, `denied by ${by}`);
      case "unanswered":
      case "worker_offline":
      case "no_spawner": {
        const why =
          reply.answer === "unanswered"
            ? `no answer in ${waitText(timeoutMs)}`
            : reply.answer === "worker_offline"
              ? "the helper went offline while waiting"
              : "nobody could be asked";
        return deps.unanswered === "allow"
          ? this.allow(ask, what, `allowed ${what}: ${why}`)
          : this.deny(ask, what, why);
      }
    }
  }

  private allow(ask: PermissionAsk, what: string, reason: string): PermissionDecision {
    const outcome = answer(ask, true);
    if (outcome.outcome === "selected") return { allowed: true, outcome, reason };
    return this.deny(ask, what, "the agent offered no allow-once option");
  }

  private deny(ask: PermissionAsk, what: string, why: string): PermissionDecision {
    return { allowed: false, outcome: answer(ask, false), reason: `denied ${what}: ${why}`, why };
  }
}
