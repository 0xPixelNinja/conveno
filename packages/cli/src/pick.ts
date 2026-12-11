import type { ConvenoClient } from "@conveno/core";
import { type Session, SessionId } from "@conveno/protocol";
import { closest } from "./fmt.js";

/**
 * The session a name or id means, or undefined when nothing matches. The session may be online
 * or offline; callers check its status where it matters.
 */
export async function findSession(
  client: ConvenoClient,
  text: string,
): Promise<Session | undefined> {
  return (await findSessionWithSuggestion(client, text)).session;
}

export interface SessionLookup {
  session?: Session;
  /** A name close to the text, when no session matches it. */
  suggestion?: string;
}

/**
 * The session a name or id means, or when nothing matches, the name closest to the text. The
 * session may be online or offline; callers check its status where it matters.
 */
export async function findSessionWithSuggestion(
  client: ConvenoClient,
  text: string,
): Promise<SessionLookup> {
  const { sessions } = await client["session.list"]({});
  if (SessionId.safeParse(text).success) {
    const session = sessions.find((s) => s.id === text);
    return session ? { session } : {};
  }
  const named = sessions.filter((s) => s.name === text);
  if (named[0]) return { session: named[0] };
  const suggestion = closest(
    text,
    sessions.map((s) => s.name),
  );
  return suggestion ? { suggestion } : {};
}
