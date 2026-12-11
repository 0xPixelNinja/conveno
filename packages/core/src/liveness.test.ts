import { describe, expect, it } from "vitest";
import {
  CLOCK_DRIFT_MS,
  clockJumped,
  evaluateLiveness,
  HEARTBEAT_INTERVAL_MS,
  OFFLINE_AFTER_MS,
  statusAfterLiveness,
} from "./liveness.js";

const alive = () => true;
const dead = () => false;

describe("evaluateLiveness", () => {
  it("has the spec timings", () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(15_000);
    expect(OFFLINE_AFTER_MS).toBe(45_000);
  });
  it("is alive within the window", () => {
    expect(evaluateLiveness({ lastSeenMs: 0, hostPid: 1 }, 44_999, alive)).toEqual({ alive: true });
  });
  it("goes offline at 45s without a heartbeat", () => {
    expect(evaluateLiveness({ lastSeenMs: 0 }, 45_000, alive)).toEqual({
      alive: false,
      reason: "heartbeat_timeout",
    });
  });
  it("goes offline at once when the host pid is dead", () => {
    expect(evaluateLiveness({ lastSeenMs: 1000, hostPid: 42 }, 1001, dead)).toEqual({
      alive: false,
      reason: "host_dead",
    });
  });
  it("skips the pid check when no pid is known", () => {
    expect(evaluateLiveness({ lastSeenMs: 0 }, 10, dead)).toEqual({ alive: true });
  });
  it("passes the pid to isAlive", () => {
    const seen: number[] = [];
    evaluateLiveness({ lastSeenMs: 0, hostPid: 77 }, 1, (p) => {
      seen.push(p);
      return true;
    });
    expect(seen).toEqual([77]);
  });
  it("maps verdicts to status", () => {
    expect(statusAfterLiveness("busy", { alive: true })).toBe("busy");
    expect(statusAfterLiveness("busy", { alive: false, reason: "host_dead" })).toBe("offline");
  });
});

describe("clockJumped", () => {
  const SWEEP = 15_000;
  const at = (wallMs: number, monoMs: number) => ({ wallMs, monoMs });
  it("is false for a normal sweep", () => {
    expect(clockJumped(at(0, 0), at(15_000, 15_000), SWEEP)).toBe(false);
    expect(clockJumped(at(0, 0), at(16_000, 15_500), SWEEP)).toBe(false);
  });
  it("is true after a sleep: the wall clock ran, the monotonic clock did not", () => {
    expect(clockJumped(at(0, 0), at(20 * 60_000, 15_000), SWEEP)).toBe(true);
  });
  it("is true for a clock step forward without a sleep", () => {
    expect(clockJumped(at(0, 0), at(5 * 60_000, 15_000), SWEEP)).toBe(true);
  });
  it("is true for a clock step back", () => {
    expect(clockJumped(at(100_000, 0), at(60_000, 15_000), SWEEP)).toBe(true);
  });
  it("is true for a sweep that ran very late, so nobody is judged on it", () => {
    expect(
      clockJumped(
        at(0, 0),
        at(2 * SWEEP + CLOCK_DRIFT_MS + 1, 2 * SWEEP + CLOCK_DRIFT_MS + 1),
        SWEEP,
      ),
    ).toBe(true);
  });
});
