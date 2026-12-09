import { describe, expect, it } from "vitest";
import { breakpointOf } from "../kit/index.js";
import { fakeSession, fleet, sid } from "./fixtures.js";
import { ACTIVITY_MAX_ROWS, ACTIVITY_MIN_LINES, age, layoutHome, sessionRows } from "./layout.js";
import { stateText } from "./util.js";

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
        const l = layoutHome(columns - 2, rows, breakpointOf(columns), want);
        expect(1 + l.sessionsH + l.activityH + 1 + 1).toBe(rows);
        if (l.activityH > 0) {
          expect(l.activityH).toBeGreaterThanOrEqual(2 + ACTIVITY_MIN_LINES);
          expect(l.activityH).toBeLessThanOrEqual(ACTIVITY_MAX_ROWS);
        }
        expect(l.mainW + (l.detailW > 0 ? l.detailW + 1 : 0)).toBe(columns - 2);
      }
    }
  });

  it("gives the sessions their rows first, then the activity the rest up to 10 rows", () => {
    // 120x30 with 5 sessions: the activity is capped at 10, the rest stays in Sessions.
    const five = layoutHome(118, 30, "wide", 6);
    expect(five.activityH).toBe(ACTIVITY_MAX_ROWS);
    expect(five.sessionsH).toBe(30 - 3 - 10);
    // 12 sessions and three headings: the activity gets what the table leaves.
    const twelve = layoutHome(118, 30, "wide", 16);
    expect(twelve.activityH).toBe(27 - 18);
  });

  it("hides the activity when fewer than 3 lines would show, and keeps every row for sessions", () => {
    const l = layoutHome(78, 24, "wide", 18);
    expect(l.activityH).toBe(0);
    expect(l.sessionsH).toBe(21);
  });

  it("docks the detail at 140 columns and up, and only there", () => {
    expect(layoutHome(98, 30, "wide", 5).docked).toBe(false);
    expect(layoutHome(98, 30, "wide", 5).detailW).toBe(0);
    const x = layoutHome(138, 40, "xwide", 5);
    expect(x.docked).toBe(true);
    expect(x.detailW).toBeGreaterThanOrEqual(44);
  });

  it("draws no boxes at the narrow breakpoint", () => {
    expect(layoutHome(48, 20, "narrow", 5).boxed).toBe(false);
    expect(layoutHome(58, 20, "medium", 5).boxed).toBe(true);
  });
});

describe("sessionRows", () => {
  it("groups by computer and folder, with each helper under the session that started it", () => {
    expect(names(sessionRows(fleet(14)))).toEqual([
      "# this computer",
      "# /code/api",
      "main",
      "  api-fix",
      "    job-10",
      "    job-8",
      "    job-9",
      "  web-1",
      "  login-page",
      "docs",
      "# /code/docs",
      "job-11",
      "notes",
      "job-12",
      "job-14",
      "# studio-linux",
      "studio-linux:review",
      "# work-laptop",
      "work-laptop:job-13",
    ]);
  });

  it("sorts a folder by what needs you, then working, then idle, then closed", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "idle-a" }),
      fakeSession(2, { name: "closed", status: "offline" }),
      fakeSession(3, { name: "busy", status: "busy" }),
      fakeSession(4, { name: "asks", status: "waiting_on_question" }),
      fakeSession(5, { name: "denied", statusText: "denied: rm -rf dist" }),
      fakeSession(6, { name: "idle-b" }),
    ]);
    expect(names(rows)).toEqual(["asks", "denied", "busy", "idle-a", "idle-b", "closed"]);
  });

  it("puts a folder with something waiting for you first", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "a", cwd: "/work/a" }),
      fakeSession(2, { name: "b", cwd: "/work/b", status: "waiting_on_question" }),
    ]);
    expect(names(rows)).toEqual(["# /work/b", "b", "# /work/a", "a"]);
  });

  it("uses a repository's root as the folder", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "a", cwd: "/work/app/src", repo: { root: "/work/app" } as never }),
      fakeSession(2, { name: "b", cwd: "/work/app/docs", repo: { root: "/work/app" } as never }),
    ]);
    expect(rows.every((r) => r.kind === "session")).toBe(true);
  });

  it("shows no heading for one folder on this computer", () => {
    expect(sessionRows(fleet(2)).every((r) => r.kind === "session")).toBe(true);
  });

  it("indents a helper under its starter, and not a session another one started in a window", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "main" }),
      fakeSession(2, {
        name: "helper",
        helper: true,
        startedBy: sid(1) as never,
        startedByName: "main" as never,
      }),
      fakeSession(3, {
        name: "window",
        startedBy: sid(1) as never,
        startedByName: "main" as never,
      }),
    ]);
    expect(names(rows)).toEqual(["main", "  helper", "window"]);
    const helper = rows.find((r) => r.kind === "session" && r.session.name === "helper");
    expect(helper?.kind === "session" && helper.lasts).toEqual([true]);
  });

  it("keeps a helper the person started at the top level, in its own folder", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "main", cwd: "/work/a" }),
      fakeSession(2, { name: "notes", helper: true, cwd: "/work/b" }),
    ]);
    expect(names(rows)).toEqual(["# /work/a", "main", "# /work/b", "notes"]);
  });

  it("lists a helper in its own folder when it works away from its starter", () => {
    const rows = sessionRows([
      fakeSession(1, { name: "main", cwd: "/work/a" }),
      fakeSession(2, { name: "far", helper: true, startedBy: sid(1) as never, cwd: "/work/b" }),
    ]);
    expect(names(rows)).toEqual(["# /work/a", "main", "# /work/b", "far"]);
  });

  it("keeps the tree's last-child marks", () => {
    const rows = sessionRows(fleet(14)).filter((r) => r.kind === "session");
    const job9 = rows.find((r) => r.kind === "session" && r.session.name === "job-9");
    expect(job9?.kind === "session" && job9.lasts).toEqual([false, true]);
  });
});

describe("words", () => {
  it("says one word, and the status text only when you must act", () => {
    expect(stateText(fleet(2)[1] as never)).toBe("waiting for permission: pnpm test --filter api");
    expect(stateText(fleet(2)[0] as never)).toBe("working");
    expect(stateText(fleet(2)[0] as never, undefined, true)).toBe("working · reviewing api/auth");
    expect(stateText(fakeSession(1, { unreadCount: 1 }))).toBe("waking up · 1 unread");
    expect(stateText(fakeSession(1))).toBe("idle");
    expect(
      stateText(fakeSession(1, { unreadCount: 1, wakeable: false, awaitsFirstMessage: true })),
    ).toBe("waits for its first message · 1 unread");
  });

  it("says how long ago", () => {
    const now = Date.parse("2026-11-27T14:00:00Z");
    expect(age("2026-11-27T14:00:20Z", now)).toBe("now");
    expect(age("2026-11-27T13:51:00Z", now)).toBe("9m");
    expect(age("2026-11-27T11:00:00Z", now)).toBe("3h");
    expect(age("2026-11-24T14:00:00Z", now)).toBe("3d");
  });
});
