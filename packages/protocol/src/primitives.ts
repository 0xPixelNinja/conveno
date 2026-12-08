import { z } from "zod";

export const CLI_KINDS = ["claude", "codex", "antigravity", "opencode", "grok"] as const;
export const CliKind = z.enum(CLI_KINDS);
export type CliKind = z.infer<typeof CliKind>;

/** How a message reaches a session, best first. */
export const DELIVERY_TIERS = ["live", "next_turn", "acp", "inbox"] as const;
export const DeliveryTier = z.enum(DELIVERY_TIERS);
export type DeliveryTier = z.infer<typeof DeliveryTier>;

export const SESSION_STATUSES = ["idle", "busy", "waiting_on_question", "offline"] as const;
export const SessionStatus = z.enum(SESSION_STATUSES);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const SESSION_NAME_PATTERN = /^[a-z0-9][a-z0-9._@-]{0,63}$/;

/** Literal recipient meaning "whoever currently holds the orchestrator role". */
export const ORCHESTRATOR_ALIAS = "orchestrator";

/** Literal recipient, the same as `orchestrator`: whoever currently holds the lead role. */
export const LEAD_ALIAS = "lead";

/** True for either name of the lead role. */
export const isLeadAlias = (to: string): boolean => to === LEAD_ALIAS || to === ORCHESTRATOR_ALIAS;

/**
 * Literal recipient for "the session I report to": the session that started this helper, or the
 * lead it was handed to. Resolved by the daemon, so a helper never holds a stale id.
 */
export const REPORTS_TO_ALIAS = "@reports-to";

/** Literal recipient (and sender name) for the person at the computer, the owner. */
export const OWNER_ALIAS = "you";

/**
 * Names no session may take. `orchestrator`, `lead` and `you` are recipient aliases; the others are the
 * senders the daemon uses for its own messages, so a session must not pose as them.
 */
export const RESERVED_SESSION_NAMES = [
  "conveno",
  ORCHESTRATOR_ALIAS,
  LEAD_ALIAS,
  OWNER_ALIAS,
  "system",
  "user",
] as const;
export const isReservedSessionName = (n: string): boolean =>
  (RESERVED_SESSION_NAMES as readonly string[]).includes(n);

/**
 * A requested name as it arrives in params: pattern only. The daemon refuses reserved names
 * itself so it can answer with a plain message instead of a schema issue list.
 */
export const SessionNameInput = z.string().regex(SESSION_NAME_PATTERN, "invalid session name");

/**
 * Human-readable session name, unique per account. Reserved names are refused. ULIDs are
 * uppercase, names are lowercase, so ids and names never collide.
 */
export const SessionName = z
  .string()
  .regex(SESSION_NAME_PATTERN, "invalid session name")
  .refine((n) => !isReservedSessionName(n), { message: "reserved session name" });
export type SessionName = z.infer<typeof SessionName>;

/**
 * A session on one of the owner's other devices, as this device shows and addresses it:
 * `<device>:<name>`. Local names never contain `:`, so the two can never collide.
 */
export const REMOTE_SESSION_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,23}:[a-z0-9][a-z0-9._@-]{0,63}$/;
export const RemoteSessionName = z
  .string()
  .regex(REMOTE_SESSION_NAME_PATTERN, "invalid remote session name");
export type RemoteSessionName = z.infer<typeof RemoteSessionName>;

/** What a person calls each tool, as plain words ("claude", "Claude Code", "agy"). */
const TOOL_WORDS: Record<string, CliKind> = {
  claude: "claude",
  "claude code": "claude",
  codex: "codex",
  opencode: "opencode",
  "open code": "opencode",
  grok: "grok",
  "grok build": "grok",
  antigravity: "antigravity",
  "antigravity cli": "antigravity",
  agy: "antigravity",
};

/** The tool a word names, ignoring case and spaces, dashes and underscores. */
export function toolNamedBy(word: string): CliKind | undefined {
  return TOOL_WORDS[
    word
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, " ")
  ];
}

/** A tool's plain name as a recipient: it means that tool's one other live session. */
export const ToolWord = z
  .string()
  .max(32)
  .refine((w) => toolNamedBy(w) !== undefined, { message: "not a tool name" });

/** UTC ISO-8601 timestamp, e.g. `2026-11-27T09:30:00.000Z`. */
export const IsoTimestamp = z.iso.datetime();
export type IsoTimestamp = z.infer<typeof IsoTimestamp>;

/** Hex-encoded SHA-256 digest (64 lowercase hex chars). */
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "expected lowercase hex sha-256");

/** Standard base64 with padding. */
export const Base64 = z
  .string()
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "invalid base64");
