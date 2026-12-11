import { readFileSync } from "node:fs";
import {
  bucketMessages,
  bucketSessions,
  bucketSpawned,
  dataPaths,
  jwtClaim,
  readAccountTokens,
  type Usage,
  type UsageEvent,
  writePrivateFileSync,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import type { Daemon } from "./context.js";

const CHECK_EVERY_MS = 60 * 60_000;
const FIRST_CHECK_MS = 30_000;

type Daily = Extract<UsageEvent, { event: "daily" }>;

/** The counters of one UTC day, as kept in usage-state.json. */
interface Counts {
  day: string;
  peakSessions: number;
  messages: number;
  spawned: number;
  clis: CliKind[];
  tui: boolean;
}

const num = (v: unknown): number => (typeof v === "number" && v >= 0 ? Math.floor(v) : 0);

function load(path: string): Counts | undefined {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<Counts> | null;
    if (!v || typeof v.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.day)) return undefined;
    return {
      day: v.day,
      peakSessions: num(v.peakSessions),
      messages: num(v.messages),
      spawned: num(v.spawned),
      clis: Array.isArray(v.clis) ? (v.clis.filter((c) => typeof c === "string") as CliKind[]) : [],
      tui: v.tui === true,
    };
  } catch {
    return undefined;
  }
}

const merge = (a: Counts, b: Counts): Counts => ({
  day: a.day,
  peakSessions: Math.max(a.peakSessions, b.peakSessions),
  messages: a.messages + b.messages,
  spawned: a.spawned + b.spawned,
  clis: [...new Set([...a.clis, ...b.clis])],
  tui: a.tui || b.tui,
});

/** The `daily` event for one finished day. Buckets only. */
async function snapshot(c: Counts, dataDir: string): Promise<Daily> {
  // The plan is a claim of the saved access token. No token: not linked.
  const tokens = await readAccountTokens(dataPaths(process.platform, dataDir).account).catch(
    () => null,
  );
  const plan = tokens ? jwtClaim(tokens.accessToken, "plan") : undefined;
  return {
    event: "daily",
    clis: c.clis,
    sessions: bucketSessions(c.peakSessions),
    messages: bucketMessages(c.messages),
    spawned: bucketSpawned(c.spawned),
    linked: !tokens ? "no" : plan === "pro" ? "pro" : "free",
    tui: c.tui ? "yes" : "no",
  };
}

/**
 * Add what the daemon counted to today's record in usage-state.json. When the stored record is
 * from an earlier day, it is replaced by today's and sent as `daily` for that day. Today's
 * partial day is never sent.
 */
async function save(daemon: Daemon, usage: Usage, dataDir: string): Promise<void> {
  const path = dataPaths(process.platform, dataDir).usageState;
  const today = daemon.now().toISOString().slice(0, 10);
  const m = daemon.usageStats;
  const mem: Counts = {
    day: today,
    peakSessions: m.peakSessions,
    messages: m.messages,
    spawned: m.spawned,
    clis: [...m.clis],
    tui: m.tui,
  };
  Object.assign(m, { messages: 0, spawned: 0, peakSessions: 0, tui: false });
  m.clis.clear();
  // Off: nothing is kept or sent.
  if (usage.mode() === "off") return;
  const stored = load(path);
  const past = stored && stored.day < today ? stored : undefined;
  const current = stored?.day === today ? merge(stored, mem) : mem;
  try {
    // Saved before the send, so a day goes out at most once.
    writePrivateFileSync(path, `${JSON.stringify(current)}\n`);
  } catch {
    // Not saved: this run's counts are lost, nothing else.
    return;
  }
  if (past) {
    usage.refreshNotice();
    await usage.sendDaily(await snapshot(past, dataDir));
  }
}

/**
 * Save the day's counters every hour (and at start, and when the daemon stops), and send `daily`
 * for the last finished day when there is one that was not sent yet.
 */
export function startDailyUsage(
  daemon: Daemon,
  usage: Usage,
  dataDir: string,
): { stop(): Promise<void> } {
  const run = async (): Promise<void> => {
    try {
      await save(daemon, usage, dataDir);
    } catch {
      // Usage data never affects the daemon.
    }
  };
  const tick = (): void => {
    if (!daemon.stopping) void run();
  };
  const first = setTimeout(tick, FIRST_CHECK_MS);
  const every = setInterval(tick, CHECK_EVERY_MS);
  first.unref();
  every.unref();
  return {
    stop: () => {
      clearTimeout(first);
      clearInterval(every);
      return run();
    },
  };
}
