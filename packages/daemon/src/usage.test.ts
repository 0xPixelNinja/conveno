import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUsage, recordUsageNotice } from "@conveno/core";
import { PROTOCOL_VERSION } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Daemon } from "./server/context.js";
import { startDailyUsage } from "./server/usage.js";
import { startHarness } from "./test-utils.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-daily-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup(env: Record<string, string> = {}) {
  const posts: Record<string, unknown>[] = [];
  let now = new Date("2026-12-10T10:00:00Z");
  const deps = {
    dataDir: dir,
    env,
    now: () => now,
    version: "0.2.6",
    fetch: (async (_u: unknown, init: RequestInit) => {
      posts.push(JSON.parse(String(init.body)));
      return new Response("");
    }) as unknown as typeof fetch,
  };
  recordUsageNotice(deps);
  const usage = createUsage(deps);
  const daemon = {
    now: () => now,
    stopping: false,
    usageStats: {
      messages: 12,
      spawned: 0,
      peakSessions: 2,
      tui: false,
      clis: new Set(["claude"]),
    },
  } as unknown as Daemon;
  return {
    posts,
    usage,
    daemon,
    at: (iso: string) => {
      now = new Date(iso);
    },
  };
}

describe("daily usage counters", () => {
  it("sends the stored previous day once, never today's partial day", async () => {
    const t = setup();
    const u = startDailyUsage(t.daemon, t.usage, dir);
    await u.stop();
    // Today's counts are saved, nothing is sent.
    expect(t.posts).toHaveLength(0);
    expect(JSON.parse(readFileSync(join(dir, "usage-state.json"), "utf8")).messages).toBe(12);
    // Next day: the stored day goes out with its counts, then fresh counters start.
    t.at("2026-12-11T09:00:00Z");
    await startDailyUsage(t.daemon, t.usage, dir).stop();
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]).toMatchObject({
      event: "daily",
      clis: ["claude"],
      sessions: "2-3",
      messages: "10-99",
      tui: "no",
    });
    expect(JSON.parse(readFileSync(join(dir, "usage-state.json"), "utf8")).day).toBe("2026-12-11");
    await startDailyUsage(t.daemon, t.usage, dir).stop();
    expect(t.posts).toHaveLength(1);
  });

  it("sends nothing and keeps nothing when usage data is off", async () => {
    const t = setup({ DO_NOT_TRACK: "1" });
    await startDailyUsage(t.daemon, t.usage, dir).stop();
    expect(() => readFileSync(join(dir, "usage-state.json"))).toThrow();
  });
});

describe("opt-out from a client", () => {
  it("turns usage data off for the daemon once a client says so", async () => {
    const t = setup();
    const h = await startHarness({ usage: t.usage });
    try {
      await h.authed("cli");
      expect(t.usage.mode()).toBe("on");
      const c = await h.client();
      await c.call("hello", {
        protocolVersion: PROTOCOL_VERSION,
        client: "mcp",
        nonce: "0".repeat(64),
        usageOff: true,
      });
      expect(t.usage.mode()).toBe("off");
    } finally {
      await h.stop();
    }
  });
});
