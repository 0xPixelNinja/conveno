import { describe, expect, it } from "vitest";
import { breakpointOf } from "../kit/index.js";
import { fakeSession, fleet, fleetActivity, sid } from "./fixtures.js";
import {
  ACTIVITY_MAX_ROWS,
  ACTIVITY_MIN_LINES,
  age,
  layoutHome,
  secondLineOrder,
  sessionRows,
} from "./layout.js";
import { clock, lastLine, stateText } from "./util.js";

const names = (rows: ReturnType<typeof sessionRows>): string[] =>
  rows.map((r) =>
    r.kind === "head" ? `# ${r.text}` : `${"  ".repeat(r.lasts.length)}${r.session.name}`,
  );

describe("layoutHome", () => {
  const sizes = [
    [60, 20],
    [80, 24],
    [100, 30],
    [120, 30],
    [140, 40],
    [200, 55],
  ] as const;

  it("splits every size exactly, with the activity 5 to 10 rows or hidden", () => {
    for (const [columns, rows] of sizes) {
      for (const want of [3, 9, 18, 40]) {
        for (const seconds of [0, 4, 12]) {
          const l = layoutHome(columns - 2, rows, breakpointOf(columns), want, seconds);
          expect(1 + l.sessionsH + l.activityH + 1 + 1).toBe(rows);
          if (l.activityH > 0) {
            expect(l.activityH).toBeGreaterThanOrEqual(2 + ACTIVITY_MIN_LINES);
            expect(l.activityH).toBeLessThanOrEqual(ACTIVITY_MAX_ROWS);
          }
          // The table and its second lines fit in the Sessions box whenever any second line shows.
          expect(l.lines2).toBeLessThanOrEqual(seconds);
          if (l.lines2 > 0) expect(want + l.lines2 + 2).toBeLessThanOrEqual(l.sessionsH);
          expect(l.mainW + (l.detailW > 0 ? l.detailW + 1 : 0)).toBe(columns - 2);
        }
      }
    }
  });

  it("gives the sessions their rows, then the activity its least, then the second lines", () => {
    // 120x30 with 5 sessions: all five second lines, the activity capped at 10, the rest blank.
    const five = layoutHome(118, 30, "wide", 6, 5);
    expect(five.lines2).toBe(5);
    expect(five.activityH).toBe(ACTIVITY_MAX_ROWS);
    expect(five.sessionsH).toBe(30 - 3 - 10);
    // 12 sessions and three headings: only what is left after the smallest activity.
    const twelve = layoutHome(118, 30, "wide", 16, 12);
    expect(twelve.lines2).toBe(27 - 18 - 5);
    expect(twelve.activityH).toBe(5);
  });

  it("hides the activity when fewer than 3 lines would show, and keeps every row for sessions", () => {
    const l = layoutHome(78, 24, "wide", 18, 6);
    expect(l.activityH).toBe(0);
    expect(l.sessionsH).toBe(21);
    expect(l.lines2).toBe(1);
    expect(layoutHome(78, 24, "wide", 30, 6).lines2).toBe(0);
  });

  it("keeps rows one line when unboxed", () => {
    expect(layoutHome(48, 30, "narrow", 6, 6).lines2).toBe(0);
  });

  it("docks the detail at 140 columns and up, and only there", () => {
    expect(layoutHome(98, 30, "wide", 5).detail).toBe("overlay");
    expect(layoutHome(98, 30, "wide", 5).detailW).toBe(0);
    const x = layoutHome(138, 40, "xwide", 5);
    expect(x.detail).toBe("docked");
    expect(x.detailW).toBeGreaterThanOrEqual(44);
  });

  it("draws no boxes at the narrow breakpoint", () => {
    expect(layoutHome(48, 20, "narrow", 5).boxed).toBe(false);
    expect(layoutHome(58, 20, "medium", 5).boxed).toBe(true);
  });
});

describe("sessionRows", () => {
  it("puts this computer first, the lead first, workers under their spawner", () => {
    expect(names(sessionRows(fleet(14)))).toEqual([
      "# this computer",
      "boss",
      "  api-fix",
      "    job-7",
      "    job-8",
      "    job-9",
      "  web-1",
      "  login-page",
      "job-11",
      "docs",
      "job-10",
      "job-12",
      "job-14",
      "# studio-linux",
      "studio-linux:review",
      "# work-laptop",
      "work-laptop:job-13",
    ]);
  });

  it("sorts the sessions that need you first within their group", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "a" }),
      fakeSession(2, { name: "b", status: "waiting_on_question" }),
      fakeSession(3, { name: "c", statusText: "denied: rm -rf dist" }),
    ]);
    expect(names(rows)).toEqual(["b", "c", "a"]);
  });

  it("shows no heading for one group on this computer", () => {
    expect(sessionRows(fleet(2)).every((r) => r.kind === "session")).toBe(true);
  });

  it("keeps the tree's last-child marks", () => {
    const rows = sessionRows(fleet(6)).filter((r) => r.kind === "session");
    const job7 = rows.find((r) => r.kind === "session" && r.session.id === sid(6));
    expect(job7?.kind === "session" && job7.lasts).toEqual([false, true]);
  });
});

describe("secondLineOrder", () => {
  it("gives the selected row first, then needs-you and denied, then leads, then table order", () => {
    const rows = sessionRows(fleet(14));
    const all = () => true;
    // boss (lead), api-fix (waits), web-1 (denied), job-11 (waits); job-9 picked.
    expect([...secondLineOrder(rows, sid(8), all, 1)]).toEqual([sid(8)]);
    expect([...secondLineOrder(rows, sid(8), all, 4)].sort()).toEqual(
      [sid(8), sid(2), sid(4), sid(10)].sort(),
    );
    expect(secondLineOrder(rows, sid(8), all, 5).has(sid(1))).toBe(true);
    expect(secondLineOrder(rows, undefined, (s) => s.id !== sid(2), 1).has(sid(4))).toBe(true);
    expect(secondLineOrder(rows, sid(8), all, 0).size).toBe(0);
  });

  it("marks the rows with workers under them", () => {
    const rows = sessionRows(fleet(6)).flatMap((r) => (r.kind === "session" ? [r] : []));
    expect(rows.filter((r) => r.kids).map((r) => r.session.name)).toEqual(["boss", "api-fix"]);
  });
});

describe("words", () => {
  it("says the status text when there is one", () => {
    expect(stateText(fleet(2)[1] as never)).toBe("waiting for permission: pnpm test --filter api");
    expect(stateText(fleet(2)[0] as never)).toBe("working · reviewing api/auth");
    expect(stateText(fakeSession(1, { unreadCount: 1 }))).toBe("waking up · 1 unread");
    expect(stateText(fakeSession(1))).toBe("idle");
  });

  it("says each session's latest message, sent or got, else its status text", () => {
    const team = fleet(6);
    const log = fleetActivity();
    const at = (i: number) => clock((log[i] as { at: number }).at);
    // boss got the newest message (from api-fix); docs only ever got one.
    expect(lastLine(team[0] as never, log, team)).toBe(
      `← api-fix "3 tests fail in api/auth"  ${at(6)}`,
    );
    expect(lastLine(team[1] as never, log, team)).toBe(
      `→ boss "3 tests fail in api/auth"  ${at(6)}`,
    );
    expect(lastLine(team[4] as never, log, team, { ascii: true })).toMatch(/^<- boss "update/);
    expect(lastLine(team[3] as never, log, team)).toBe("denied: rm -rf dist");
    expect(lastLine(team[5] as never, log, team)).toBeUndefined();
    const odd = fakeSession(9, { statusText: "line\x1bone\n two" });
    expect(lastLine(odd, [], [odd])).toBe("line one two");
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-11-27T14:00:00Z");
    expect(age("2026-11-27T14:00:20Z", now)).toBe("now");
    expect(age("2026-11-27T13:51:00Z", now)).toBe("9m");
    expect(age("2026-11-27T11:00:00Z", now)).toBe("3h");
    expect(age("2026-11-24T14:00:00Z", now)).toBe("3d");
  });
});
