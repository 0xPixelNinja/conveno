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
const limits = { limit: 3, windowMs: 60_000 };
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
  it("pauses at the limit within the window and forgets runs outside it", () => {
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
  it("uses a session's own limit over the default, for runs and for hops", () => {
    const runs = [iso(T0 - 1_000)];
    expect(decideAutoContinue({ auto: true, runs, limit: 1 }, one, T0, limits)).toMatchObject({
      pause: "limit",
    });
    expect(decideAutoContinue({ auto: true, runs, limit: 50 }, one, T0, limits).continue).toBe(
      true,
    );
    expect(
      decideAutoContinue({ auto: true, runs: [], limit: 5 }, [{ hops: 4 }], T0, limits).continue,
    ).toBe(true);
  });
  it("counts a chain of automatic turns against the same limit", () => {
    // A fresh session (no runs of its own) still stops a message 3 automatic turns deep.
    expect(
      decideAutoContinue({ auto: true, runs: [] }, [{ hops: 1 }, { hops: 3 }], T0, limits),
    ).toEqual({ continue: false, reason: "pause", pause: "limit" });
    expect(decideAutoContinue({ auto: true, runs: [] }, [{ hops: 2 }], T0, limits).continue).toBe(
      true,
    );
  });
});

describe("autoLimitsFromEnv", () => {
  it("reads positive integers and ignores the rest", () => {
    expect(autoLimitsFromEnv({})).toEqual(DEFAULT_AUTO_LIMITS);
    expect(DEFAULT_AUTO_LIMITS).toEqual({ limit: 20, windowMs: 3_600_000 });
    expect(
      autoLimitsFromEnv({ CONVENO_AUTO_LIMIT: "4", CONVENO_AUTO_WINDOW_MINUTES: "2" }),
    ).toEqual({ limit: 4, windowMs: 120_000 });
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
  it("names the pause", () => {
    expect(pauseLabel("limit")).toBe("paused by limit");
  });
});
