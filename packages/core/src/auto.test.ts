import { newSessionId } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import {
  autoCandidates,
  autoLimitsFromEnv,
  DEFAULT_AUTO_LIMITS,
  decideAutoContinue,
  isOrchestratorTask,
  pauseLabel,
  turnHops,
} from "./auto.js";
import { createEntry } from "./mailbox.js";
import { textMessage } from "./test-utils.js";

const T0 = Date.parse("2026-11-27T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const limits = { brakeLimit: 3, brakeWindowMs: 60_000, maxHops: 4 };
const one = [{ hops: 0 }];

describe("decideAutoContinue", () => {
  it("continues when on, not paused and something waits, and records the run", () => {
    const d = decideAutoContinue({ auto: true, runs: [] }, one, T0, limits);
    expect(d).toEqual({ continue: true, runs: [iso(T0)] });
  });
  it("does nothing when off, paused, or with nothing waiting", () => {
    expect(decideAutoContinue({ auto: false, runs: [] }, one, T0, limits)).toEqual({
      continue: false,
      reason: "off",
    });
    expect(
      decideAutoContinue({ auto: true, pausedBy: "limit", runs: [] }, one, T0, limits),
    ).toEqual({ continue: false, reason: "paused" });
    expect(decideAutoContinue({ auto: true, runs: [] }, [], T0, limits)).toEqual({
      continue: false,
      reason: "nothing",
    });
  });
  it("applies the brake within the window and forgets runs outside it", () => {
    const runs = [iso(T0 - 50_000), iso(T0 - 40_000), iso(T0 - 30_000)];
    expect(decideAutoContinue({ auto: true, runs }, one, T0, limits)).toEqual({
      continue: false,
      reason: "pause",
      pause: "limit",
    });
    const later = decideAutoContinue({ auto: true, runs }, one, T0 + 15_000, limits);
    expect(later.continue).toBe(true);
    if (later.continue) expect(later.runs).toHaveLength(3);
  });
  it("uses a session's own brake limit over the default", () => {
    const runs = [iso(T0 - 1_000)];
    expect(decideAutoContinue({ auto: true, runs, limit: 1 }, one, T0, limits)).toMatchObject({
      pause: "limit",
    });
    expect(decideAutoContinue({ auto: true, runs, limit: 50 }, one, T0, limits).continue).toBe(
      true,
    );
  });
  it("trips the loop guard on a message with too many hops, before the brake", () => {
    const runs = [iso(T0 - 3_000), iso(T0 - 2_000), iso(T0 - 1_000)];
    expect(
      decideAutoContinue({ auto: true, runs }, [{ hops: 1 }, { hops: 4 }], T0, limits),
    ).toEqual({ continue: false, reason: "pause", pause: "loop" });
    expect(decideAutoContinue({ auto: true, runs: [] }, [{ hops: 3 }], T0, limits).continue).toBe(
      true,
    );
  });
});

describe("autoLimitsFromEnv", () => {
  it("reads positive integers and ignores the rest", () => {
    expect(autoLimitsFromEnv({})).toEqual(DEFAULT_AUTO_LIMITS);
    expect(DEFAULT_AUTO_LIMITS).toEqual({ brakeLimit: 20, brakeWindowMs: 3_600_000, maxHops: 10 });
    expect(
      autoLimitsFromEnv({
        CONVENO_AUTO_LIMIT: "4",
        CONVENO_AUTO_WINDOW_MINUTES: "2",
        CONVENO_AUTO_MAX_HOPS: "3",
      }),
    ).toEqual({ brakeLimit: 4, brakeWindowMs: 120_000, maxHops: 3 });
    expect(
      autoLimitsFromEnv({ CONVENO_AUTO_LIMIT: "0", CONVENO_AUTO_WINDOW_MINUTES: "x" }),
    ).toEqual(DEFAULT_AUTO_LIMITS);
  });
});

describe("autoCandidates and turnHops", () => {
  it("skips the session's own messages, system notices and handed-over entries", () => {
    const me = newSessionId();
    const other = textMessage("from a peer");
    const own = textMessage("from me", { from: me });
    const system = { ...textMessage("x"), kind: "system", body: { event: "e" } } as never;
    const delivered = { ...createEntry(textMessage("old"), iso(T0)), state: "delivered" as const };
    const out = autoCandidates(
      [
        createEntry(own, iso(T0)),
        createEntry(other, iso(T0)),
        createEntry(system, iso(T0)),
        delivered,
      ],
      me,
    );
    expect(out.map((e) => e.message.id)).toEqual([other.id]);
  });
  it("counts one more hop than the most behind any handed-over message", () => {
    expect(turnHops([{}, { hops: 2 }, { hops: 0 }])).toBe(3);
    expect(turnHops([{}])).toBe(1);
  });
});

describe("isOrchestratorTask and pauseLabel", () => {
  it("is true only for a non-system message from the current orchestrator", () => {
    const orch = newSessionId();
    expect(isOrchestratorTask(textMessage("x", { from: orch }), orch)).toBe(true);
    expect(isOrchestratorTask(textMessage("x"), orch)).toBe(false);
    expect(isOrchestratorTask(textMessage("x", { from: orch }), null)).toBe(false);
  });
  it("names the two pauses", () => {
    expect(pauseLabel("limit")).toBe("paused by limit");
    expect(pauseLabel("loop")).toBe("paused by loop guard");
  });
});
