import type { Session } from "@conveno/protocol";
import type { ConvenoClient } from "../client.js";
import { readSpawnRecord, type SpawnRecord, spawnRecordPath } from "./registry.js";

/** How long an MCP server inside an ACP worker waits for its host to register the session. */
export const ACP_ATTACH_TIMEOUT_MS = 30_000;

/**
 * The session an MCP server inside an ACP worker acts as. The `conveno acp-host` that started the
 * worker registers the session and owns it (heartbeat, status, unregister); the MCP server only
 * borrows its id, so the worker shows up once. The host writes the id into the spawn record after
 * registering, which can be a moment after the agent starts its MCP servers, so this waits for it.
 */
export async function attachAcpSession(
  client: Pick<ConvenoClient, "session.list">,
  dataDir: string,
  record: SpawnRecord,
  opts: { timeoutMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<Session> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const end = now() + (opts.timeoutMs ?? ACP_ATTACH_TIMEOUT_MS);
  const path = spawnRecordPath(dataDir, record.name);
  for (;;) {
    const id = readSpawnRecord(path)?.sessionId ?? record.sessionId;
    if (id !== undefined) {
      const { sessions } = await client["session.list"]({ includeOffline: true });
      const s = sessions.find((x) => x.id === id);
      if (s) return s;
    }
    if (now() >= end) {
      throw new Error(
        `The Conveno ACP host of ${record.name} did not register its session. See its log in the Conveno data folder, logs/spawn/${record.name}.log.`,
      );
    }
    await sleep(200);
  }
}
