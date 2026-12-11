import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bucketCount,
  bucketMessages,
  bucketSecs,
  bucketSessions,
  bucketSpawned,
  COMMON_FIELDS,
  channelOf,
  createUsage,
  EVENT_FIELDS,
  recordUsageNotice,
  type UsageEvent,
  usageMode,
} from "./usage.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-usage-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const daily: UsageEvent = {
  event: "daily",
  clis: ["claude"],
  sessions: "2-3",
  messages: "1-9",
  spawned: "0",
  linked: "no",
  tui: "yes",
};

function setup(env: Record<string, string> = {}, at = "2026-12-11T10:00:00Z") {
  let now = new Date(at);
  const sent: { url: unknown; init: RequestInit }[] = [];
  const lines: string[] = [];
  const deps = {
    dataDir: dir,
    env,
    now: () => now,
    version: "0.2.6",
    platform: "linux",
    arch: "x64",
    nodeVersion: "v24.1.0",
    fetch: (async (url: unknown, init: RequestInit) => {
      sent.push({ url, init });
      return new Response("");
    }) as unknown as typeof fetch,
    debugOut: (l: string) => lines.push(l),
  };
  return {
    deps,
    sent,
    lines,
    at: (iso: string) => {
      now = new Date(iso);
    },
  };
}

describe("off switches", () => {
  it("reads the environment", () => {
    expect(usageMode({})).toBe("on");
    expect(usageMode({ DO_NOT_TRACK: "1" })).toBe("off");
    expect(usageMode({ DO_NOT_TRACK: "0" })).toBe("on");
    expect(usageMode({ DO_NOT_TRACK: "" })).toBe("on");
    expect(usageMode({ DO_NOT_TRACK: "false" })).toBe("on");
    for (const v of ["0", "false", "off"]) expect(usageMode({ CONVENO_TELEMETRY: v })).toBe("off");
    expect(usageMode({ GITHUB_ACTIONS: "true" })).toBe("off");
    expect(usageMode({ CI: "1", CONVENO_TELEMETRY: "1" })).toBe("on");
    expect(usageMode({ CONVENO_TELEMETRY_DEBUG: "1" })).toBe("debug");
    expect(usageMode({ CONVENO_TELEMETRY_DEBUG: "1", DO_NOT_TRACK: "1" })).toBe("off");
  });

  it("sends nothing and writes nothing when off", async () => {
    const t = setup({ DO_NOT_TRACK: "1" });
    expect(recordUsageNotice(t.deps)).toBe(false);
    await createUsage(t.deps).send(daily);
    expect(t.sent).toHaveLength(0);
    expect(existsSync(join(dir, "usage-id"))).toBe(false);
    expect(existsSync(join(dir, "settings.json"))).toBe(false);
  });
});

describe("first run", () => {
  it("sends nothing and writes no id until the terms line was shown", async () => {
    const t = setup();
    await createUsage(t.deps).send(daily);
    expect(t.sent).toHaveLength(0);
    expect(existsSync(join(dir, "usage-id"))).toBe(false);
    expect(recordUsageNotice(t.deps)).toBe(true);
    // A later run sends, and keeps the id file private.
    await createUsage(t.deps).send(daily);
    expect(t.sent).toHaveLength(1);
    if (process.platform !== "win32") expect(statSync(join(dir, "usage-id")).mode & 0o077).toBe(0);
  });

  it("can start in the run that showed the line", async () => {
    const t = setup();
    const u = createUsage(t.deps);
    u.noticeShownNow();
    await u.send(daily);
    expect(t.sent).toHaveLength(1);
  });
});

describe("the request", () => {
  it("posts only the allowed keys, with the id changing each month", async () => {
    const t = setup();
    recordUsageNotice(t.deps);
    const u = createUsage(t.deps);
    await u.send({ ...daily, extra: "/home/me", name: "x" } as UsageEvent);
    const { url, init } = t.sent[0] as (typeof t.sent)[number];
    expect(url).toBe("https://api.conveno.dev/v1/usage");
    expect(init.headers).toEqual({
      "content-type": "application/json",
      "user-agent": "conveno/0.2.6",
    });
    const b = JSON.parse(init.body as string);
    expect(Object.keys(b).sort()).toEqual([...COMMON_FIELDS, ...EVENT_FIELDS.daily].sort());
    expect(b).toMatchObject({ os: "linux", arch: "x64", node: 24, ch: "latest", v: "0.2.6" });
    expect(b.id).toMatch(/^[0-9a-f]{16}$/);
    await u.send(daily);
    t.at("2026-12-28T10:00:00Z");
    await u.send(daily);
    t.at("2027-01-02T10:00:00Z");
    await u.send(daily);
    const ids = t.sent.map((s) => JSON.parse(s.init.body as string).id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).toBe(ids[0]);
    expect(ids[3]).not.toBe(ids[0]);
    expect(readFileSync(join(dir, "usage-id"), "utf8").trim()).toMatch(/^[0-9a-f]{32}$/);
  });

  it("never throws when offline", async () => {
    const t = setup();
    recordUsageNotice(t.deps);
    const u = createUsage({
      ...t.deps,
      fetch: (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
    });
    await expect(u.send(daily)).resolves.toBeUndefined();
  });

  it("sends an error once per code per day, and daily on every call (the caller keeps it to one a day)", async () => {
    const t = setup();
    recordUsageNotice(t.deps);
    const u = createUsage(t.deps);
    await u.reportError("cli_not_found", "setup", "codex");
    await u.reportError("cli_not_found", "setup", "codex");
    await u.reportError("daemon_start_failed", "daemon");
    expect(t.sent).toHaveLength(2);
    expect(existsSync(join(dir, "usage-errors.json"))).toBe(true);
    expect(existsSync(join(dir, "usage-state.json"))).toBe(false);
    await u.sendDaily(daily as Extract<UsageEvent, { event: "daily" }>);
    expect(t.sent).toHaveLength(3);
  });

  it("stops for good after optOut", async () => {
    const t = setup();
    recordUsageNotice(t.deps);
    const u = createUsage(t.deps);
    u.optOut();
    await u.send(daily);
    expect(t.sent).toHaveLength(0);
  });
});

describe("debug mode", () => {
  it("prints one JSON line and sends nothing, writing nothing", async () => {
    const t = setup({ CONVENO_TELEMETRY_DEBUG: "1" });
    await createUsage(t.deps).send(daily);
    expect(t.sent).toHaveLength(0);
    expect(t.lines).toHaveLength(1);
    expect(JSON.parse(t.lines[0] as string).event).toBe("daily");
    expect(existsSync(join(dir, "usage-id"))).toBe(false);
  });

  it("lists each tool once", async () => {
    const t = setup({ CONVENO_TELEMETRY_DEBUG: "1" });
    await createUsage(t.deps).send({ ...daily, clis: ["claude", "codex", "claude"] });
    expect(JSON.parse(t.lines[0] as string).clis).toEqual(["claude", "codex"]);
  });

  it("prints id none-yet when there is no id file, and the real id when there is", async () => {
    const t = setup({ CONVENO_TELEMETRY_DEBUG: "1" });
    await createUsage(t.deps).send(daily);
    expect(JSON.parse(t.lines[0] as string).id).toBe("none-yet");
    writeFileSync(join(dir, "usage-id"), `${"a".repeat(32)}\n`);
    await createUsage(t.deps).send(daily);
    expect(JSON.parse(t.lines[1] as string).id).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("buckets", () => {
  it("maps counts to the agreed ranges", () => {
    expect([0, 1, 3, 7, 15, 16].map(bucketSessions)).toEqual([
      "0",
      "1",
      "2-3",
      "4-7",
      "8-15",
      "16+",
    ]);
    expect([0, 9, 99, 999, 1000].map(bucketMessages)).toEqual([
      "0",
      "1-9",
      "10-99",
      "100-999",
      "1000+",
    ]);
    expect([0, 4, 5].map(bucketSpawned)).toEqual(["0", "1-4", "5+"]);
    expect([1, 9, 10].map(bucketCount)).toEqual(["1", "2-9", "10+"]);
    expect([29, 30, 120, 121].map(bucketSecs)).toEqual(["<30", "30-120", "30-120", "120+"]);
    expect([channelOf("0.2.6"), channelOf("0.2.6-rc.5"), channelOf("x")]).toEqual([
      "latest",
      "next",
      "other",
    ]);
  });
});
