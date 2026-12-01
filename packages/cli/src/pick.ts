import type { ConvenoClient } from "@conveno/core";
import { type Session, SessionId } from "@conveno/protocol";

/** The online session a name or id means, or undefined when nothing matches. */
export async function findSession(
  client: ConvenoClient,
  text: string,
): Promise<Session | undefined> {
  const { sessions } = await client["session.list"]({});
  if (SessionId.safeParse(text).success) return sessions.find((s) => s.id === text);
  const named = sessions.filter((s) => s.name === text);
  return named[0];
}
