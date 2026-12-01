import type { ConvenoClient } from "@conveno/core";
import { type Session, SessionId } from "@conveno/protocol";

/**
 * The session a name or id means. A name means the online session that has it; with none online
 * it falls back to the newest offline one. Returns undefined when nothing matches.
 */
export async function findSession(
  client: ConvenoClient,
  text: string,
): Promise<Session | undefined> {
  const { sessions } = await client["session.list"]({ includeOffline: true });
  if (SessionId.safeParse(text).success) return sessions.find((s) => s.id === text);
  const named = sessions.filter((s) => s.name === text);
  return named.find((s) => s.status !== "offline") ?? named[0];
}
