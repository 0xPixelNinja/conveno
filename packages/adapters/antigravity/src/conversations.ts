import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir } from "@conveno/core";

/**
 * Antigravity tells a hook its `conversationId`; the sidecar that wakes an idle conversation
 * (`conveno sidecar antigravity`) has no hook and no host pid, only Conveno sessions. The hook
 * writes one small file per session, `<data dir>/antigravity/conversations/<session id>.json`,
 * and the sidecar reads it.
 */
export const conversationsDir = (
  base: string = dataDir(process.platform, process.env, homedir()),
) => join(base, "antigravity", "conversations");

const fileOf = (base: string, sessionId: string): string =>
  join(conversationsDir(base), `${sessionId}.json`);

// Session ids are ULIDs; refuse anything else so an id can never name a path.
const SAFE = /^[A-Za-z0-9]{1,64}$/;
// Conversation ids are UUIDs; the sidecar passes this value as an argument to `agentapi`.
const UUID = /^[0-9a-fA-F-]{8,64}$/;

/** Remember which conversation a session is. Writes only when the answer changed. Never throws. */
export async function recordConversation(
  sessionId: string,
  conversationId: string,
  base?: string,
): Promise<void> {
  if (!SAFE.test(sessionId) || !UUID.test(conversationId)) return;
  try {
    const dataBase = base ?? dataDir(process.platform, process.env, homedir());
    if ((await conversationOf(sessionId, dataBase)) === conversationId) return;
    await mkdir(conversationsDir(dataBase), { recursive: true });
    const path = fileOf(dataBase, sessionId);
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ conversationId })}\n`, "utf8");
    await rename(tmp, path);
  } catch {
    // The mapping is a convenience for the sidecar; a hook must never fail over it.
  }
}

/** The conversation a session was last seen in, or null. */
export async function conversationOf(sessionId: string, base?: string): Promise<string | null> {
  if (!SAFE.test(sessionId)) return null;
  try {
    const dataBase = base ?? dataDir(process.platform, process.env, homedir());
    const raw = JSON.parse(await readFile(fileOf(dataBase, sessionId), "utf8")) as {
      conversationId?: unknown;
    };
    return typeof raw.conversationId === "string" && UUID.test(raw.conversationId)
      ? raw.conversationId
      : null;
  } catch {
    return null;
  }
}
