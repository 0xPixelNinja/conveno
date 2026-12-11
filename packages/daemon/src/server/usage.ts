import {
  bucketMessages,
  bucketSessions,
  bucketSpawned,
  dataPaths,
  jwtClaim,
  readAccountTokens,
  readSettings,
  type Usage,
  type UsageEvent,
} from "@conveno/core";
import type { Daemon } from "./context.js";

const CHECK_EVERY_MS = 60 * 60_000;
const FIRST_CHECK_MS = 30_000;

type Daily = Extract<UsageEvent, { event: "daily" }>;

/** The `daily` event from what the daemon counted since the last one. Buckets only. */
async function snapshot(daemon: Daemon, dataDir: string): Promise<Daily> {
  const paths = dataPaths(process.platform, dataDir);
  const s = daemon.usageStats;
  // The plan is a claim of the saved access token. No token: not linked.
  const tokens = await readAccountTokens(paths.account).catch(() => null);
  const plan = tokens ? jwtClaim(tokens.accessToken, "plan") : undefined;
  return {
    event: "daily",
    clis: readSettings(paths.settings).tools ?? [],
    sessions: bucketSessions(s.peakSessions),
    messages: bucketMessages(s.messages),
    spawned: bucketSpawned(s.spawned),
    linked: !tokens ? "no" : plan === "pro" ? "pro" : "free",
    tui: s.tui ? "yes" : "no",
  };
}

/**
 * Send the daily usage event shortly after start and check again every hour. The client sends at
 * most one a UTC day. Counters restart after each send, so they cover the time since the last one.
 */
export function startDailyUsage(daemon: Daemon, usage: Usage, dataDir: string): () => void {
  const tick = async (): Promise<void> => {
    try {
      if (daemon.stopping) return;
      usage.refreshNotice();
      if (await usage.sendDaily(await snapshot(daemon, dataDir))) {
        Object.assign(daemon.usageStats, { messages: 0, spawned: 0, peakSessions: 0, tui: false });
      }
    } catch {
      // Usage data never affects the daemon.
    }
  };
  const first = setTimeout(() => void tick(), FIRST_CHECK_MS);
  const every = setInterval(() => void tick(), CHECK_EVERY_MS);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
