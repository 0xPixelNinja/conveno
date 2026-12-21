import {
  type CliKind,
  RpcErrorCode,
  SESSION_NAME_PATTERN,
  type SessionId,
  SessionName,
} from "@conveno/protocol";
import { ConvenoError } from "./errors.js";
import { isOnline } from "./liveness.js";

export interface NamedSession {
  id: SessionId;
  name: string;
  /** Which tool the session runs, when known: lets a message go to "claude" or "codex" by tool. */
  cli?: CliKind;
  status: "idle" | "busy" | "waiting_on_question" | "offline";
  /** Missed its heartbeats since then; still a member (see `Session.awaySince`). */
  awaySince?: string;
  /** A background helper Conveno drives, not a window someone has open. */
  helper?: boolean;
  /** Ended for good: never a recipient. */
  retired?: boolean;
}

const MAX_NAME = 64;

const LATIN_FOLD: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
};

/** FNV-1a over the code points, four hex digits: a stable tag for names with no ASCII in them. */
function shortTag(raw: string): string {
  let h = 0x811c9dc5;
  for (const ch of raw.normalize("NFC")) {
    h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return (h & 0xffff).toString(16).padStart(4, "0");
}

/**
 * Make a directory name safe to embed in a session name: lowercase, `[a-z0-9._-]`, non-empty.
 * Accented Latin letters lose their marks (`Jürgen` is `jurgen`); a name with no ASCII letters at
 * all (`项目`) becomes `workspace-<tag>`, so two such folders still get different names.
 */
export function sanitizeNamePart(raw: string): string {
  const folded = raw
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[ßæœøđðłþ]/g, (c) => LATIN_FOLD[c] ?? c);
  const cleaned = folded
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "");
  if (cleaned !== "") return cleaned;
  return /[\p{L}\p{N}]/u.test(raw) ? `workspace-${shortTag(raw)}` : "workspace";
}

/**
 * `<cli>@<repo-basename>-<n>` with the lowest `n >= 1` not used by a non-offline session.
 * The repo part is truncated when needed so the whole name fits the protocol limit.
 */
export function generateSessionName(
  cli: CliKind,
  repoBasename: string,
  sessions: readonly Pick<NamedSession, "name" | "status">[],
): string {
  const taken = new Set(sessions.filter(isOnline).map((s) => s.name));
  const prefix = `${cli}@`;
  for (let n = 1; ; n++) {
    const suffix = `-${n}`;
    const room = MAX_NAME - prefix.length - suffix.length;
    const base = sanitizeNamePart(repoBasename).slice(0, room);
    const name = `${prefix}${base}${suffix}`;
    if (!taken.has(name)) return name;
  }
}

/**
 * Validate a rename. Returns the name to store. Throws `ConvenoError`:
 * InvalidParams for a bad name, Conflict when another non-offline session already uses it.
 * Renaming to your own current name is allowed (no-op).
 */
export function validateRename(
  sessionId: SessionId,
  requested: string,
  sessions: readonly NamedSession[],
): string {
  if (!SESSION_NAME_PATTERN.test(requested)) {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      `Invalid session name "${requested}". Use 1 to 64 characters: lowercase letters, digits, ".", "_", "@" or "-", starting with a letter or digit.`,
    );
  }
  const parsed = SessionName.safeParse(requested);
  if (!parsed.success) {
    throw new ConvenoError(
      RpcErrorCode.InvalidParams,
      `"${requested}" is reserved. Pick a different name.`,
    );
  }
  const clash = sessions.find((s) => s.id !== sessionId && isOnline(s) && s.name === requested);
  if (clash) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `The name "${requested}" is already used by an active session. Pick a different name.`,
    );
  }
  return parsed.data;
}

/**
 * Does a session name match a pattern? A pattern is an exact name, or a simple glob where `*`
 * matches any run of characters, including none. Nothing else is special, and the dot is literal.
 */
export function nameMatchesPattern(pattern: string, name: string): boolean {
  if (!pattern.includes("*")) return pattern === name;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(name);
}
