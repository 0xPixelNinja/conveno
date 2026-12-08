import { newSessionId } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import {
  autoCandidates,
  autoLimitsFromEnv,
  autoLimitsOf,
  chainLimitOf,
  DEFAULT_AUTO_LIMITS,
  decideAutoContinue,
  isOrchestratorTask,
  pausedNotice,
  turnHops,
} from "./auto.js";
import { createEntry } from "./mailbox.js";
import { textMessage } from "./test-utils.js";

const T0 = Date.parse("2026-11-27T09:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const limits = { limit: 3, windowMs: 60_000 };
const one = [{ hops: 0 }];

describe("decideAutoContinue", () => {
  it("continues when something waits, and records the run", () => {
    const d = decideAutoContinue({ runs: [] }, one, T0, limits);
    expect(d).toEqual({ continue: true, runs: [iso(T0)] });
  });
  it("does nothing with nothing waiting", () => {
    expect(decideAutoContinue({ runs: [] }, [], T0, limits)).toEqual({
      continue: false,
      reason: "nothing",
    });
  });
  it("holds back at the limit within the window and recovers once runs fall out of it", () => {
    const runs = [iso(T0 - 50_000), iso(T0 - 40_000), iso(T0 - 30_000)];
    expect(decideAutoContinue({ runs }, one, T0, limits)).toEqual({
      continue: false,
      reason: "limit",
      which: "hourly",
    });
    const later = decideAutoContinue({ runs }, one, T0 + 15_000, limits);
    expect(later.continue).toBe(true);
    if (later.continue) expect(later.runs).toHaveLength(3);
  });
  it("counts a chain of automatic turns against the same limit", () => {
    // A fresh session (no runs of its own) still stops a message 3 automatic turns deep.
    expect(decideAutoContinue({ runs: [] }, [{ hops: 1 }, { hops: 3 }], T0, limits)).toEqual({
      continue: false,
      reason: "limit",
      which: "chain",
    });
    expect(decideAutoContinue({ runs: [] }, [{ hops: 2 }], T0, limits).continue).toBe(true);
  });
  it("keeps chains shorter than the hourly limit when told to", () => {
    const l = { limit: 60, windowMs: 3_600_000, chain: 20 };
    expect(decideAutoContinue({ runs: [] }, [{ hops: 19 }], T0, l).continue).toBe(true);
    expect(decideAutoContinue({ runs: [] }, [{ hops: 20 }], T0, l)).toMatchObject({
      which: "chain",
    });
    // A chain is never longer than the hourly limit.
    const low = { limit: 5, windowMs: 3_600_000, chain: 20 };
    expect(decideAutoContinue({ runs: [] }, [{ hops: 5 }], T0, low)).toMatchObject({
      which: "chain",
    });
  });
});

describe("autoLimitsFromEnv", () => {
  it("reads positive integers and ignores the rest", () => {
    expect(autoLimitsFromEnv({})).toEqual(DEFAULT_AUTO_LIMITS);
    expect(DEFAULT_AUTO_LIMITS).toEqual({ limit: 300, windowMs: 3_600_000, chain: 100 });
    expect(
      autoLimitsFromEnv({ CONVENO_AUTO_LIMIT: "4", CONVENO_AUTO_WINDOW_MINUTES: "2" }),
    ).toEqual({ limit: 4, windowMs: 120_000, chain: 100 });
    expect(autoLimitsFromEnv({ CONVENO_AUTO_CHAIN: "8" }).chain).toBe(8);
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
  it("lets a needs-you or done notice wake, but never a quiet message", () => {
    const me = newSessionId();
    const notice = (event: string) =>
      createEntry({ ...textMessage("x"), kind: "system", body: { event } } as never, iso(T0));
    const quiet = createEntry({ ...textMessage("for the record"), quiet: true }, iso(T0));
    const out = autoCandidates(
      [notice("needs.you"), notice("session.done"), notice("permission.asked"), quiet],
      me,
    );
    expect(out.map((e) => (e.message.body as { event?: string }).event)).toEqual([
      "needs.you",
      "session.done",
    ]);
  });
  it("never wakes for the lead role coming or going, but wakes for a moved report", () => {
    const me = newSessionId();
    const notice = (event: string) =>
      createEntry({ ...textMessage("x"), kind: "system", body: { event } } as never, iso(T0));
    const result = createEntry(textMessage("helper result"), iso(T0));
    expect(
      autoCandidates([notice("orchestrator.granted"), notice("orchestrator.revoked")], me),
    ).toEqual([]);
    const out = autoCandidates([notice("orchestrator.granted"), result], me);
    expect(out.map((e) => e.message.id)).toEqual([result.message.id]);
  });
  it("counts one more hop than the most behind any handed-over message", () => {
    expect(turnHops([{}, { hops: 2 }, { hops: 0 }])).toBe(3);
    expect(turnHops([{}])).toBe(1);
  });
});

describe("isOrchestratorTask", () => {
  it("is true only for a non-system message from the current orchestrator", () => {
    const orch = newSessionId();
    expect(isOrchestratorTask(textMessage("x", { from: orch }), orch)).toBe(true);
    expect(isOrchestratorTask(textMessage("x"), orch)).toBe(false);
    expect(isOrchestratorTask(textMessage("x", { from: orch }), null)).toBe(false);
  });
  it("follows the stamp made at send time when there is one", () => {
    const old = newSessionId();
    const now = newSessionId();
    // Sent by the lead before a swap: still a task after the lead changed.
    const task = { ...textMessage("x", { from: old }), fromLead: true };
    expect(isOrchestratorTask(task, now)).toBe(true);
    expect(isOrchestratorTask(task, null)).toBe(true);
    // Sent by the old lead after the swap: a plain message, even while it holds nothing.
    const late = { ...textMessage("x", { from: old }), fromLead: false };
    expect(isOrchestratorTask(late, old)).toBe(false);
  });
});

describe("notices are not turns or hops", () => {
  const notice = { hops: 500, message: { kind: "system" as const } };
  const work = { hops: 0, message: { kind: "text" as const } };
  it("go through a spent hourly limit and a spent chain, and leave the count alone", () => {
    const runs = [iso(T0 - 1000), iso(T0 - 2000), iso(T0 - 3000)];
    expect(decideAutoContinue({ runs }, [notice], T0, limits)).toEqual({ continue: true, runs });
    expect(
      decideAutoContinue({ runs: [] }, [notice], T0, { limit: 3, windowMs: 60_000, chain: 1 }),
    ).toMatchObject({ continue: true });
  });
  it("do not hide that real work is over the limit", () => {
    const runs = [iso(T0 - 1000), iso(T0 - 2000), iso(T0 - 3000)];
    expect(decideAutoContinue({ runs }, [notice, work], T0, limits)).toMatchObject({
      which: "hourly",
    });
  });
  it("add no hop, but keep the hops they carry, so a turn a pause notice started still counts", () => {
    expect(turnHops([{ ...notice, hops: 0 }])).toBe(0);
    expect(
      turnHops([
        { ...notice, hops: 0 },
        { hops: 2, message: { kind: "text" } },
      ]),
    ).toBe(3);
    expect(turnHops([notice])).toBe(500);
    expect(turnHops([notice, { hops: 2, message: { kind: "text" } }])).toBe(500);
  });
  it("a message with no hops (the person's) starts the chain at one", () => {
    expect(turnHops([{ hops: 0 }])).toBe(1);
  });
});

describe("a chain of no limit", () => {
  it("is none, even under an hourly limit of 100", () => {
    const l = autoLimitsOf({}, { autoTurnsPerHour: 100, autoHops: 0 });
    expect(l.limit).toBe(100);
    expect(chainLimitOf(l)).toBe(Number.POSITIVE_INFINITY);
    expect(decideAutoContinue({ runs: [] }, [{ hops: 100 }, { hops: 500 }], T0, l)).toMatchObject({
      continue: true,
    });
  });
  it("still stops at the hourly limit, and a chosen chain above the hourly limit is capped by it", () => {
    const l = autoLimitsOf({}, { autoTurnsPerHour: 100, autoHops: 300 });
    expect(chainLimitOf(l)).toBe(100);
    expect(chainLimitOf(autoLimitsOf({ CONVENO_AUTO_LIMIT: "50" }, {}))).toBe(50);
  });
});

describe("pausedNotice", () => {
  it("says plainly what stopped and how to go on", () => {
    expect(pausedNotice("api", "hourly", DEFAULT_AUTO_LIMITS)).toBe(
      "api paused: it woke itself 300 times this hour. Messages to it wait, the lead's too. It goes on when the hour allows it, or at once when the user types in its window or writes to it in Conveno.",
    );
    expect(pausedNotice("api", "chain", DEFAULT_AUTO_LIMITS)).toBe(
      "api paused: it and the others answered each other 100 times with nobody typing. Messages to it wait, the lead's too. Only the user can start it again: they type in its window or write to it in Conveno.",
    );
  });
});

describe("autoLimitsOf", () => {
  it("uses the defaults when nothing is chosen", () => {
    expect(autoLimitsOf({}, {})).toEqual(DEFAULT_AUTO_LIMITS);
  });
  it("uses the choice saved in settings, and 0 means no limit", () => {
    expect(autoLimitsOf({}, { autoTurnsPerHour: 1000, autoHops: 50 })).toMatchObject({
      limit: 1000,
      chain: 50,
    });
    const none = autoLimitsOf({}, { autoTurnsPerHour: 0, autoHops: 0 });
    expect(none.limit).toBe(Number.POSITIVE_INFINITY);
    expect(none.chain).toBe(Number.POSITIVE_INFINITY);
    // Nothing stops a session that has no limit.
    const runs = Array.from({ length: 5000 }, () => iso(T0));
    expect(decideAutoContinue({ runs }, [{ hops: 9000 }], T0, none).continue).toBe(true);
  });
  it("lets the environment override the saved choice", () => {
    expect(
      autoLimitsOf(
        { CONVENO_AUTO_LIMIT: "20", CONVENO_AUTO_CHAIN: "5" },
        { autoTurnsPerHour: 0, autoHops: 0 },
      ),
    ).toMatchObject({ limit: 20, chain: 5 });
    // A value that is not a positive number does not override it.
    expect(autoLimitsOf({ CONVENO_AUTO_LIMIT: "0" }, { autoTurnsPerHour: 100 }).limit).toBe(100);
  });
});
