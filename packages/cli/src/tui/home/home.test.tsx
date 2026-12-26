import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit, renderAt } from "../kit/harness.js";
import { cellWidth, DialogProvider } from "../kit/index.js";
import { MouseHub } from "../mouse.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider } from "../ui.js";
import type { HomeDeps } from "./deps.js";
import { fakeSession, fakeStore, fleet, fleetActivity, sid } from "./fixtures.js";
import { Home } from "./Home.js";
import { FLASH_MS } from "./sessions.js";
import { clock, problemLine, problemsOf } from "./util.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";
const LEFT = "\x1b[D";
const UP = "\x1b[A";

function fakeDeps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
    startService: async () => undefined,
    restartService: async () => undefined,
    loginStart: async () => true,
    removeSetup: async () => undefined,
    ...over,
  };
}

interface Mount {
  columns?: number;
  rows?: number;
  state?: Partial<AppState>;
  actions?: Partial<AppActions>;
  deps?: HomeDeps;
  ascii?: boolean;
  /** The clock the screens read. */
  now?: () => number;
}

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function mount(opts: Mount = {}) {
  const store = fakeStore(opts.state ?? {}, opts.actions ?? {}, opts.now);
  const onQuit = vi.fn();
  const onSetup = vi.fn();
  let write = (_k: string): void => undefined;
  const hub = new MouseHub({ inject: (k) => write(k) });
  const columns = opts.columns ?? 100;
  const rows = opts.rows ?? 30;
  const r = renderAt(
    <MouseProvider value={hub}>
      <Kit ascii={opts.ascii ?? false} colour={false}>
        <DialogProvider>
          <Home store={store} deps={opts.deps ?? fakeDeps()} onSetup={onSetup} onQuit={onQuit} />
        </DialogProvider>
      </Kit>
    </MouseProvider>,
    columns,
    rows,
  );
  write = (k) => r.stdin.write(k);
  mounted.push(r);
  const frame = (): string => r.lastFrame() ?? "";
  const lines = (): string[] => frame().split("\n");
  const press = (key: string, check: () => void) => pressUntil(r.stdin, key, check);
  /** Click the first place `text` shows, as a person would. */
  const click = async (text: string, double = false): Promise<void> => {
    const ls = lines();
    const row = ls.findIndex((l) => l.includes(text));
    if (row < 0) throw new Error(`"${text}" is not on screen:\n${frame()}`);
    const col = cellWidth((ls[row] as string).slice(0, (ls[row] as string).indexOf(text))) + 1;
    await hubReady(hub, "click", col, row);
    const e = {
      kind: "press",
      button: "left",
      x: col,
      y: row,
      delta: 0,
      shift: false,
      alt: false,
      ctrl: false,
    } as const;
    hub.dispatch(e);
    if (double) hub.dispatch(e);
    await flush();
  };
  /** The row that shows `text` has the selection marker. */
  const selected = (text: string) => () =>
    expect(lines().find((l) => l.includes(text)) ?? "").toMatch(/› /);
  return { selected, r, hub, store, onQuit, onSetup, frame, lines, press, click, columns, rows };
}

/** Type one key at a time, like a person. */
async function type(m: { r: { stdin: { write(s: string): void } } }, text: string): Promise<void> {
  // Often right after a box opened: let its key handlers attach (an effect after the frame) first.
  await flush();
  for (const ch of text) {
    m.r.stdin.write(ch);
    await flush(2);
  }
}

const team = (n: number): Partial<AppState> => ({ sessions: fleet(n), activity: fleetActivity() });

describe("home: the layout", () => {
  it("shows an empty state with no sessions", async () => {
    const m = mount();
    await flush();
    expect(m.frame()).toContain("No AI tools open yet.");
    expect(m.frame()).toContain("Open any connected tool");
    expect(m.frame()).toContain("0 open");
  });

  const sizes = [
    [60, 20],
    [80, 24],
    [100, 30],
    [120, 30],
    [140, 40],
    [200, 55],
  ] as const;

  for (const n of [2, 5, 6, 12, 14]) {
    for (const [columns, rows] of sizes) {
      it(`draws ${n} sessions at ${columns}x${rows} with nothing overlapping`, async () => {
        const m = mount({ columns, rows, state: team(n) });
        await flush();
        const ls = m.lines();
        expect(ls.length).toBeLessThanOrEqual(rows);
        for (const l of ls) expect(cellWidth(l)).toBeLessThanOrEqual(columns);
        // Header, the Sessions box, the Activity box under it (or none), the key bar last.
        expect(ls[0]).toContain("c● conveno");
        const sTop = ls.findIndex((l) => l.includes("╭─ Sessions"));
        const aTop = ls.findIndex((l) => l.includes("╭─ Activity"));
        expect(sTop).toBe(1);
        const sBottom = ls.findIndex((l, i) => i > sTop && l.trimStart().startsWith("╰"));
        if (aTop >= 0) {
          expect(sBottom).toBe(aTop - 1);
          const aBottom = ls.findIndex((l, i) => i > aTop && l.trimStart().startsWith("╰"));
          // At most 10 rows with its border, at least 3 lines inside.
          expect(aBottom - aTop + 1).toBeLessThanOrEqual(10);
          expect(aBottom - aTop - 1).toBeGreaterThanOrEqual(3);
          expect(aBottom).toBe(rows - 3);
        } else {
          expect(sBottom).toBe(rows - 3);
        }
        expect(ls[ls.length - 1]).toContain("? keys");
        // Each session shows on one row only, and all of them when there is room.
        for (const s of fleet(n)) {
          const short = s.name.split(":").pop() as string;
          // Only the Sessions box: the activity and the detail name sessions too.
          const edge = (ls[sTop] as string).indexOf("╮") + 1;
          const hits = ls
            .slice(sTop, sBottom)
            .filter((l) => /[◉●○✗·]/.test(l.slice(0, 7)))
            .filter((l) =>
              new RegExp(`(?:Code|Codex|OpenCode|Antigravity|Build) ${short}(?:\\s|$)`).test(
                l.slice(0, edge),
              ),
            );
          expect(hits.length).toBeLessThanOrEqual(1);
          if (n <= 6) expect(m.frame()).toContain(short);
        }
      });
    }
  }

  it("keeps each session to one row and gives the activity 10 rows at 5 sessions, 120x30", async () => {
    const m = mount({ columns: 120, rows: 30, state: team(5) });
    await flush();
    const ls = m.lines();
    const aTop = ls.findIndex((l) => l.includes("╭─ Activity"));
    // No message text in the Sessions box.
    expect(ls.slice(0, aTop).some((l) => l.includes('"'))).toBe(false);
    expect(ls.length - 2 - aTop).toBe(10);
  });

  it("hides the activity when it does not fit, with its newest line on the status line", async () => {
    const m = mount({ columns: 80, rows: 24, state: team(14) });
    await flush();
    expect(m.frame()).not.toContain("Activity");
    const ls = m.lines();
    expect(ls[ls.length - 2]).toContain("12:10  OpenCode woke up");
    expect(ls[ls.length - 1]).toContain("a activity");
    // Something more urgent wins the status line.
    m.store.set({
      setup: {
        clis: [{ cli: "codex", label: "Codex", status: "needs-update" }],
        health: [{ level: "warn", text: "Codex needs an update", fixId: "init:codex" }],
      },
    });
    await vi.waitFor(() => expect(m.frame()).toContain("Codex needs a quick"));
    expect(m.frame()).not.toContain("OpenCode woke up");
  });
  it("nests helpers under the session that started them", async () => {
    const m = mount({ state: team(14) });
    await flush();
    const f = m.frame();
    expect(f).toContain("├─ Codex api-fix");
    expect(f).toContain("│  ├─ Antigravity job-10");
    expect(f).toContain("│  └─ OpenCode job-9");
    expect(f).toContain("this computer");
    expect(f).toContain("studio-linux");
  });

  it("groups by folder, and says who started each helper and window", async () => {
    const m = mount({ columns: 120, rows: 40, state: team(14) });
    await flush();
    const ls = m.lines();
    const line = (text: string) => ls.find((l) => l.includes(text)) ?? "";
    expect(ls.findIndex((l) => l.includes("/code/api"))).toBeLessThan(
      ls.findIndex((l) => l.includes("/code/docs")),
    );
    expect(line("Codex api-fix")).toContain("helper · started by main");
    expect(line("Codex job-8")).toContain("helper · started by api-fix");
    expect(line("Claude Code notes")).toContain("helper · started by you");
    // A window another session started says so, and is not nested like a helper.
    expect(line("Grok Build docs")).toContain("started by main");
    expect(line("Grok Build docs")).not.toContain("helper");
    expect(line("Grok Build docs")).not.toContain("├");
    expect(line("Claude Code main")).not.toContain("started by");
  });

  it("uses one form of how it started on every row of a narrow table", async () => {
    const m = mount({ columns: 80, rows: 40, state: team(6) });
    await flush();
    const helpers = m.lines().filter((l) => l.includes("│") && /\bhelper\b/.test(l));
    expect(helpers.length).toBeGreaterThan(1);
    for (const l of helpers) expect(l).not.toMatch(/helper · /);
    expect(m.frame()).not.toContain("star…");
  });

  it("uses two cells a level and the ASCII twins when it has to", async () => {
    const m = mount({ columns: 70, rows: 24, state: team(6), ascii: true });
    await flush();
    expect(m.frame()).toContain("+ Codex api-fix");
    expect(m.frame()).toContain("@");
  });

  it("shows the status text, has no MODEL column, and drops AGE when narrow", async () => {
    const m = mount({ columns: 140, rows: 40, state: team(14) });
    await flush();
    expect(m.frame()).toContain("waiting for permission: pnpm test");
    expect(m.frame()).toContain("denied: rm -rf dist");
    expect(m.frame()).toContain("AGE");
    expect(m.frame()).not.toContain("MODEL");
    const n = mount({ columns: 60, rows: 20, state: team(14) });
    await flush();
    expect(n.frame()).not.toContain("AGE");
    expect(n.frame()).toContain("STATE");
  });

  it("lets STATE take the room that is left, with AGE at the right edge", async () => {
    for (const columns of [80, 120, 160]) {
      const m = mount({ columns, rows: 40, state: team(6) });
      await flush();
      const row = m.lines().find((l) => l.includes("Codex api-fix")) ?? "";
      expect(row, `${columns}`).toMatch(/ \d+d │/);
      expect(row, `${columns}`).not.toMatch(/ \d+d {2,}\S/);
    }
  });

  it("counts open sessions, the ones that need you and the denied ones", async () => {
    const m = mount({ columns: 140, rows: 40, state: team(14) });
    await flush();
    expect(m.lines()[0]).toContain("14 open · 3 need you · 1 denied · 2 on other computers");
  });

  it("docks the detail at 140 columns and opens it as a dialog at 100 on space", async () => {
    const x = mount({ columns: 140, rows: 40, state: team(14) });
    await flush();
    expect(x.frame()).toContain("╭─ Claude Code (main)");
    expect(x.frame()).toContain("helpers   3 (1 working, 1 needs you");
    expect(x.frame()).not.toContain("sonnet · high");

    const m = mount({ columns: 100, rows: 30, state: team(14) });
    await flush();
    expect(m.frame()).not.toContain("helpers   3");
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press(" ", () => expect(m.frame()).toContain("Waiting on you"));
    expect(m.frame()).toContain("started   helper · started by main");
    expect(m.frame()).toContain("model     gpt-5 · high");
    // A dialog titled with the session, centred: the page under it keeps its rows.
    expect(m.frame()).toMatch(/╭─ Codex \(api-fix\) ─+ esc close ─╮/);
    // The title names it, so the body does not again; rows keep their first character.
    expect(m.frame()).not.toContain("Codex  api-fix");
    expect(m.frame()).toContain("│ state     ◉ waiting for you");
    expect(m.frame()).toContain("│ unread    2");
    for (const l of m.lines()) expect(cellWidth(l)).toBeLessThanOrEqual(100);
    expect(m.lines()[1]).toContain("╭─ Sessions");
    await m.press(ESC, () => expect(m.frame()).not.toContain("Waiting on you"));
    // Space closes it too; ↑↓ in it move the selection and the dialog follows.
    await m.press(" ", () => expect(m.frame()).toContain("Waiting on you"));
    await m.press(" ", () => expect(m.frame()).not.toContain("Waiting on you"));
    await m.press(" ", () => expect(m.frame()).toContain("╭─ Codex (api-fix)"));
    await m.press(UP, () => expect(m.frame()).toContain("╭─ Claude Code (main)"));
    expect(m.frame()).not.toContain("╭─ Codex (api-fix)");
    await m.press(ESC, () => expect(m.frame()).not.toContain("esc close"));
    expect(m.lines().find((l) => l.includes("Claude Code main"))).toContain("›");
    // Enter messages the session shown; Esc there comes back to the peek.
    await m.press(" ", () => expect(m.frame()).toContain("╭─ Claude Code (main)"));
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Message Claude Code (main)"));
    await m.press(ESC, () => expect(m.frame()).toContain("╭─ Claude Code (main)"));
  });

  it("cuts the peek at the bottom and leaves out a heading with no rows under it", async () => {
    for (const rows of [22, 24, 26, 30]) {
      const m = mount({ columns: 100, rows, state: team(14) });
      await flush();
      await m.press(DOWN, m.selected("Codex api-fix"));
      await m.press(" ", () => expect(m.frame()).toContain("╭─ Codex (api-fix)"));
      const ls = m.lines();
      const keys = ls.findIndex((l) => l.includes("↑↓ move · enter message · esc close"));
      for (let y = 0; y < keys; y++) {
        if (/│ ─ (Waiting on you|Last messages|Helpers) ─/.test(ls[y] as string)) {
          // A row of its own under the heading, not the blank row above the key bar.
          expect(y + 2).toBeLessThan(keys);
          // The heading's line fills the width, with no dots at its end.
          expect((ls[y] as string).match(/│ ─ [^│]*│/)?.[0]).not.toContain("…");
        }
      }
    }
  });

  it("shows the details from the menu and goes back to it", async () => {
    const m = mount({ columns: 100, rows: 30, state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "details");
    await m.press("\r", () => expect(m.frame()).toContain("esc back"));
    expect(m.frame()).toContain("╭─ Claude Code (main)");
    await m.press(ESC, () => expect(m.frame()).toContain("What would you like"));
    // With the detail docked, the menu has no "Show details".
    const x = mount({ columns: 140, rows: 40, state: team(6) });
    await flush();
    await x.press("/", () => expect(x.frame()).toContain("What would you like"));
    expect(x.frame()).not.toContain("Show details");
    expect(x.frame()).toContain("Send a message");
  });

  it("asks for a taller window when home does not fit, and never draws past the last row", async () => {
    for (const rows of [5, 8]) {
      const m = mount({ columns: 80, rows, state: team(6) });
      await flush();
      expect(m.frame()).toContain("Make the window a");
      expect(m.lines().length).toBeLessThanOrEqual(rows);
    }
    const ok = mount({ columns: 80, rows: 9, state: team(6) });
    await flush();
    expect(ok.frame()).toContain("Sessions");
    expect(ok.lines().length).toBeLessThanOrEqual(9);
  });

  it("asks for a wider window under 40 columns and draws no boxes from 40 to 59", async () => {
    const t = mount({ columns: 36, rows: 10, state: team(6) });
    await flush();
    expect(t.frame()).toContain("Make the window a");
    const n = mount({ columns: 50, rows: 20, state: team(6) });
    await flush();
    expect(n.frame()).not.toContain("╭");
    expect(n.frame()).toContain("Sessions");
    expect(n.frame()).toContain("Codex api-fix");
  });

  it("lists the activity, newest last", async () => {
    const m = mount({ state: team(6) });
    await flush();
    const ls = m.lines();
    const a = ls.findIndex((l) => l.includes("OpenCode woke up"));
    const b = ls.findIndex((l) => l.includes("12:09  Codex"));
    expect(b).toBeGreaterThan(0);
    expect(a).toBe(b + 1);
  });

  it("flashes an arrow on the sender's and the recipient's rows, then clears it", async () => {
    const m = mount({ state: team(6) });
    await flush();
    m.store.set({ lastMessage: { id: "m1", from: sid(5), to: sid(3), at: 0 } });
    await vi.waitFor(() => {
      expect(m.frame()).toContain("Grok Build docs →");
      expect(m.frame()).toContain("OpenCode login-page ←");
    });
    await vi.waitFor(() => expect(m.frame()).not.toContain("docs →"), { timeout: FLASH_MS + 1500 });
  });
});

describe("home: keys", () => {
  it("sends a message to the session you picked, from a dialog", async () => {
    const send = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { send } });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("m", () => expect(m.frame()).toContain("╭─ Message Codex"));
    expect(m.frame()).toContain("╭─ Message Codex (api-fix)");
    expect(m.frame()).toContain("what should it do?");
    // Opened with a key: Cancel, esc closes; the focus is in the box, so no button is highlighted.
    expect(m.frame()).toContain("esc close");
    expect(m.frame()).toContain("Cancel");
    expect(m.frame()).not.toContain("[ Send ]");
    await type(m, "run the tests");
    await m.press("\r", () => expect(send).toHaveBeenCalledWith("api-fix", "run the tests"));
    await vi.waitFor(() => expect(m.frame()).toContain("Sent to Codex."));
    await vi.waitFor(() => expect(m.frame()).not.toContain("Message Codex"));
  });

  it("quits on ctrl+c while a send hangs", async () => {
    const send = vi.fn(() => new Promise<void>(() => undefined));
    const m = mount({ state: team(2), actions: { send } });
    await flush();
    await m.press("m", () => expect(m.frame()).toContain("Message Claude Code"));
    await type(m, "hi");
    await m.press("\r", () => expect(send).toHaveBeenCalled());
    await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalled());
  });

  it("cancels a message with esc, and keeps the dialog open with the reason when one fails", async () => {
    const send = vi.fn(async () => {
      throw new Error("Nobody by that name.");
    });
    const m = mount({ state: team(2), actions: { send } });
    await flush();
    // The title names the session even when it is the only one of its tool.
    await m.press("m", () => expect(m.frame()).toContain("Message Claude Code (main)"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Message Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Message Claude Code"));
    await type(m, "hi");
    await m.press("\r", () => expect(m.frame()).toContain("Nobody by that name."));
    expect(m.frame()).toContain("Message Claude Code");
  });

  it("clears the typed text on ctrl+c before quitting", async () => {
    const m = mount({ state: team(2) });
    await flush();
    await m.press("m", () => expect(m.frame()).toContain("Message Claude Code"));
    await type(m, "hello");
    await m.press("\x03", () => expect(m.frame()).toContain("what should it do?"));
    expect(m.onQuit).not.toHaveBeenCalled();
    await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalledTimes(1));
  });

  it("sends to no one else when the session went away while typing", async () => {
    const send = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { send } });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("m", () => expect(m.frame()).toContain("Message Codex"));
    await type(m, "hi");
    m.store.set({ sessions: fleet(6).filter((s) => s.name !== "api-fix") });
    await flush();
    await m.press("\r", () => expect(m.frame()).toContain("Codex is gone."));
    await vi.waitFor(() => expect(m.frame()).not.toContain("Message Codex"));
    expect(send).not.toHaveBeenCalled();
  });

  it("renames nothing when the session went away, and the keys still work", async () => {
    const rename = vi.fn(async () => undefined);
    const m = mount({ state: team(1), actions: { rename } });
    await flush();
    await m.press("r", () => expect(m.frame()).toContain("╭─ Rename"));
    m.store.set({ sessions: [] });
    await flush();
    await m.press("\r", () => expect(m.frame()).toContain("is gone."));
    await m.press("?", () => expect(m.frame()).toContain("All the keys"));
    expect(rename).not.toHaveBeenCalled();
  });

  it("tells you when nobody is open", async () => {
    const m = mount();
    await flush();
    await m.press("m", () => expect(m.frame()).toContain("Nobody is open yet."));
  });

  it("shows a helper's whole last answer on enter, scrolls it, and messages it on m", async () => {
    const text = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the answer.`).join("\n");
    const lastAnswer = vi.fn(async () => ({
      text,
      outcome: "completed" as const,
      at: "2026-11-27T14:12:00.000Z",
    }));
    const m = mount({ state: team(6), actions: { lastAnswer }, rows: 24 });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("\r", () => expect(m.frame()).toContain("Line 1 of the answer."));
    expect(lastAnswer).toHaveBeenCalledWith(sid(2));
    expect(m.frame()).toContain("╭─ Codex");
    expect(m.frame()).toContain("Finished");
    expect(m.frame()).toContain("gpt-5 · high");
    expect(m.frame()).not.toContain("Line 40 of the answer.");
    for (let i = 0; i < 60; i++) m.r.stdin.write(DOWN);
    await vi.waitFor(() => expect(m.frame()).toContain("Line 40 of the answer."));
    expect(m.frame()).not.toContain("Line 1 of the answer.");
    await m.press("m", () => expect(m.frame()).toContain("╭─ Message Codex (api-fix)"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("╭─ Message Codex"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Line 40 of the answer."));
  });

  it("says so when a helper has not answered yet", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("\r", () => expect(m.frame()).toContain("It has not answered yet."));
  });

  it("says the key bar's enter shows the last answer on a helper, and messages on any other", async () => {
    const m = mount({ state: team(6) });
    await flush();
    expect(m.lines()[m.lines().length - 1]).toContain("enter message");
    await m.press(DOWN, m.selected("Codex api-fix"));
    await vi.waitFor(() => expect(m.lines()[m.lines().length - 1]).toContain("enter last answer"));
    expect(m.lines()[m.lines().length - 1]).toContain("m message");
  });

  it("takes a message on enter for a session that was started in a window", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press(DOWN, m.selected("Antigravity web-1"));
    await m.press(DOWN, m.selected("OpenCode login-page"));
    await m.press(DOWN, m.selected("Grok Build docs"));
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Message Grok Build (docs)"));
  });

  it("has no key for a lead any more", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    m.r.stdin.write("l");
    await flush();
    expect(m.frame()).not.toContain("╭─ Put in charge");
    await m.press("?", () => expect(m.frame()).toContain("All the keys"));
    expect(m.frame()).not.toContain("in charge");
    expect(m.frame()).not.toMatch(/\blead\b/);
  });

  it("asks before it stops a helper, and says a window has to be closed", async () => {
    const stop = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { stop } });
    await flush();
    await m.press("s", () => expect(m.frame()).toContain("runs in its own window"));
    expect(stop).not.toHaveBeenCalled();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("s", () => expect(m.frame()).toContain("Stop api-fix?"));
    expect(m.frame()).toContain("╭─ Stop");
    await m.press("y", () => expect(stop).toHaveBeenCalledWith(sid(2)));
  });

  it("answers the confirm dialog with a click", async () => {
    const remove = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { remove } });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("x", () => expect(m.frame()).toContain("api-fix is still running."));
    expect(m.frame()).toContain("It will come back");
    expect(m.frame()).toContain("Remove it anyway?");
    await m.click("Remove (y)");
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(sid(2)));
    await vi.waitFor(() => expect(m.frame()).toContain("Removed api-fix."));
  });

  it("does not warn when the session is already offline", async () => {
    const sessions = fleet(1).map((x) => ({ ...x, status: "offline" as const }));
    const m = mount({ state: { sessions } });
    await flush();
    await m.press("x", () => expect(m.frame()).toContain("Remove main from the list?"));
    expect(m.frame()).not.toContain("still running");
  });

  it("removes nothing when the answer is n or esc", async () => {
    const remove = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { remove } });
    await flush();
    await m.press("x", () => expect(m.frame()).toContain("Remove it anyway?"));
    await m.press("n", () => expect(m.frame()).not.toContain("Remove it anyway?"));
    await m.press("x", () => expect(m.frame()).toContain("Remove it anyway?"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Remove it anyway?"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("renames in a dialog, starting from the name, and refuses names the daemon would refuse", async () => {
    const rename = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { rename } });
    await flush();
    await m.press("r", () => expect(m.frame()).toContain("╭─ Rename Claude Code (main)"));
    expect(m.frame()).toContain("› main");
    expect(m.frame()).not.toContain("[ Rename ]");
    await type(m, "-2");
    await m.press("\r", () => expect(rename).toHaveBeenCalledWith(sid(1), "main-2"));
    await vi.waitFor(() => expect(m.frame()).toContain("Renamed to main-2."));
    await m.press("r", () => expect(m.frame()).toContain("╭─ Rename"));
    await type(m, " X");
    await m.press("\r", () => expect(m.frame()).toContain("Use lowercase letters"));
    // The error shows in the dialog, which stays open.
    expect(m.frame()).toContain("╭─ Rename");
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it("will not rename or remove a session on another computer", async () => {
    const m = mount({ columns: 140, rows: 40, state: team(14) });
    await flush();
    await m.click("Codex job-13");
    await vi.waitFor(() => expect(m.frame()).toContain("╭─ Codex (job-13)"));
    await m.press("r", () => expect(m.frame()).toContain("Rename it there."));
    await m.press("x", () => expect(m.frame()).toContain("Remove it there."));
  });

  it("quits with q and ctrl+c", async () => {
    const m = mount({ state: team(2) });
    await flush();
    await m.press("q", () => expect(m.onQuit).toHaveBeenCalledTimes(1));
    await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalledTimes(2));
  });

  it("lists every key on ?, and a pick does what the key does", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("?", () => expect(m.frame()).toContain("╭─ All the keys"));
    expect(m.frame()).toContain("its last answer");
    for (let i = 0; i < 5; i++) {
      m.r.stdin.write(DOWN);
      await flush(3);
    }
    await vi.waitFor(() => expect(m.frame()).toContain("› r"));
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Rename"));
  });
});

describe("home: the key bar with a session", () => {
  it("keeps q quit at 80 columns and drops r rename first", async () => {
    const m = mount({ columns: 80, rows: 24, state: team(6) });
    await flush();
    const bar = m.lines().at(-1) ?? "";
    expect(bar).toContain("q quit");
    expect(bar).not.toContain("r rename");
  });
});

describe("home: the activity log", () => {
  it("opens on a, scrolls with the wheel and closes on esc, with or without the Activity box", async () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      at: new Date(2026, 10, 27, 12, i).getTime(),
      text: `line ${i + 1}`,
    }));
    for (const [columns, rows] of [
      [100, 30],
      [80, 24],
    ] as const) {
      const m = mount({ columns, rows, state: { ...team(14), activity: many } });
      await flush();
      await m.press("a", () => expect(m.frame()).toContain("╭─ Activity"));
      expect(m.frame()).toContain("esc close");
      expect(m.frame()).toContain("12:39  line 40");
      // Keys go to the dialog, not to home.
      await m.press("q", () => expect(m.frame()).toContain("line 40"));
      expect(m.onQuit).not.toHaveBeenCalled();
      const row = m.lines().findIndex((l) => l.includes("line 39"));
      await hubReady(m.hub, "wheel", 20, row);
      for (let i = 0; i < 3; i++) {
        m.hub.dispatch({
          kind: "wheel",
          button: "left",
          x: 20,
          y: row,
          delta: -1,
          shift: false,
          alt: false,
          ctrl: false,
        });
        await flush();
      }
      await vi.waitFor(() => expect(m.frame()).not.toContain("line 40"));
      await m.press(DOWN, () => undefined);
      await m.press(ESC, () => expect(m.frame()).not.toContain("esc close"));
      m.selected("Claude Code main")();
    }
  });

  it("is in the menu and the key list", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("Show all the activity"));
    await type(m, "activity");
    await m.press("\r", () => expect(m.frame()).toContain("↑↓ scroll"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("↑↓ scroll"));
  });
});

describe("home: the menu", () => {
  it("opens as a dialog, and the screen under it ignores keys", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    // q and arrows go to the menu, not to home.
    await type(m, "q");
    expect(m.onQuit).not.toHaveBeenCalled();
    expect(m.frame()).toMatch(/› Quit/);
    expect(m.frame()).not.toContain("Send a message");
    await m.press(ESC, () => expect(m.frame()).not.toContain("What would you like"));
    m.selected("Claude Code main")();
    await m.press("\x10", () => expect(m.frame()).toContain("What would you like"));
  });

  it("narrows as you type and runs the pick", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "rename");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Rename"));
    expect(m.frame()).not.toContain("What would you like");
  });

  it("goes back to the menu, filter kept, from a dialog opened there; a save closes both", async () => {
    const rename = vi.fn(async () => undefined);
    const remove = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { rename, remove } });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "rename");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Rename"));
    expect(m.frame()).toContain("esc back");
    expect(m.frame()).toContain("Back");
    expect(m.frame()).not.toContain("Cancel");
    await m.press(ESC, () => expect(m.frame()).toContain("What would you like"));
    expect(m.frame()).toContain("› rename");
    // The Back button does the same.
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Rename"));
    await m.press(DOWN, () => expect(m.frame()).toContain("[ Rename ]"));
    await m.press(LEFT, () => expect(m.frame()).toContain("[ Back ]"));
    await m.press("\r", () => expect(m.frame()).toContain("What would you like"));
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Rename"));
    await type(m, "-2");
    await m.press("\r", () => expect(rename).toHaveBeenCalledWith(sid(1), "main-2"));
    await vi.waitFor(() => expect(m.frame()).toContain("Renamed to main-2."));
    expect(m.frame()).not.toContain("What would you like");
    // A yes/no: No and esc go back to the menu, Yes closes both.
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "remove this");
    await m.press("\r", () => expect(m.frame()).toContain("Remove it anyway?"));
    expect(m.frame()).toContain("esc back");
    await m.press(ESC, () => expect(m.frame()).toContain("What would you like"));
    await m.press("\r", () => expect(m.frame()).toContain("Remove it anyway?"));
    await m.press("n", () => expect(m.frame()).toContain("What would you like"));
    await m.press("\r", () => expect(m.frame()).toContain("Remove it anyway?"));
    await m.press("y", () => expect(remove).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).not.toContain("What would you like"));
  });

  it("opens with a click on the key bar and runs a clicked row", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.click("/ menu");
    await vi.waitFor(() => expect(m.frame()).toContain("What would you like"));
    await m.click("Rename", true);
    await vi.waitFor(() => expect(m.frame()).toContain("╭─ Rename"));
  });

  it("opens the other screens as dialogs over home and comes back", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "helper settings");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Helper settings"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Helper models/));
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Helper models"));
    // Home is still there under it.
    expect(m.lines()[1]).toContain("╭─ Sessions");
    // Esc goes back one step: to Helper settings, then the menu, then home.
    await m.press(ESC, () => expect(m.frame()).not.toContain("╭─ Helper models"));
    expect(m.frame()).toContain("╭─ Helper settings");
    expect(m.frame()).toMatch(/› Helper models/);
    await m.press(ESC, () => expect(m.frame()).not.toContain("╭─ Helper settings"));
    expect(m.frame()).toContain("What would you like");
    expect(m.frame()).toContain("╭─ Sessions");
    await m.press(ESC, () => expect(m.frame()).not.toContain("What would you like"));
  });

  it("goes back to the menu from every screen it opens", async () => {
    const m = mount({ state: team(6) });
    await flush();
    for (const [query, title] of [
      ["your tools", "╭─ Your tools"],
      ["other computers", "╭─ Other computers"],
      ["account", "╭─ Account"],
      ["stop or start", "╭─ Stop or start Conveno"],
      ["restart", "╭─ Restart Conveno"],
      ["uninstall", "╭─ Uninstall Conveno"],
    ]) {
      await m.press("/", () => expect(m.frame()).toContain("What would you like"));
      await type(m, query as string);
      await m.press("\r", () => expect(m.frame()).toContain(title));
      await m.press(ESC, () => expect(m.frame()).not.toContain(title));
      expect(m.frame()).toContain("What would you like");
      await m.press(ESC, () => expect(m.frame()).not.toContain("What would you like"));
    }
  });

  it("closes the screen and the menu after a save", async () => {
    const setWorkerAccess = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { setWorkerAccess } });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "helper settings");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Helper settings"));
    await m.press("\r", () => expect(m.frame()).toContain("› Edit"));
    await m.press(DOWN, () => expect(m.frame()).toContain("› Everything"));
    await m.press("\r", () => expect(m.frame()).toContain("Helpers now get full access."));
    expect(m.frame()).not.toContain("What would you like");
  });

  it("saves the limits from the menu: turns an hour, then back and forth", async () => {
    const setLimits = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { setLimits } });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "limits");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Limits"));
    await vi.waitFor(() => expect(m.frame()).toContain("› 300"));
    expect(m.frame()).toContain("1000");
    expect(m.frame()).toContain("No limit");
    await m.press(DOWN, () => expect(m.frame()).toContain("› 1000"));
    await m.press("\r", () => expect(m.frame()).toContain("Back and forth in"));
    expect(m.frame()).toContain("› 100");
    await m.press(DOWN, () => expect(m.frame()).toContain("› 300"));
    await m.press(DOWN, () => expect(m.frame()).toContain("› No limit"));
    await m.press("\r", () => expect(m.frame()).toContain("Limits saved."));
    expect(setLimits).toHaveBeenCalledWith({ turns: 1000, hops: 0 });
    expect(m.frame()).not.toContain("What would you like");
  });

  it("goes back from the second limits step to the first, and then to the menu", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "limits");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Limits"));
    await vi.waitFor(() => expect(m.frame()).toContain("› 300"));
    await m.press("\r", () => expect(m.frame()).toContain("Back and forth in"));
    await m.press(ESC, () => expect(m.frame()).toContain("Automatic turns an hour"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("╭─ Limits"));
    expect(m.frame()).toContain("What would you like");
  });

  it("offers 'until I answer' as a wait, saves it and skips the last question", async () => {
    const setWorkerAccess = vi.fn(async () => undefined);
    const m = mount({ state: team(6), actions: { setWorkerAccess } });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "helper settings");
    await m.press("\r", () => expect(m.frame()).toContain("╭─ Helper settings"));
    await m.press("\r", () => expect(m.frame()).toContain("› Edit"));
    await m.press("\r", () => expect(m.frame()).toContain("Wait for an answer"));
    for (let i = 0; i < 5; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toContain("› Until I answer"));
    expect(m.frame()).toContain("Waits until you answer");
    await m.press("\r", () => expect(m.frame()).toContain("Helpers now get edit access."));
    expect(setWorkerAccess).toHaveBeenCalledWith({
      access: "edit",
      unanswered: "deny",
      waitSec: 0,
    });
  });

  it("closes the menu for a pick that is not a screen", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "start a helper");
    await m.press("\r", () => expect(m.frame()).toContain("No tool is ready"));
    expect(m.frame()).not.toContain("What would you like");
  });

  it("runs the setup again from Your tools, and quits from the menu", async () => {
    const m = mount({ state: team(2) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "your tools");
    await m.press("\r", () => expect(m.frame()).toContain("set up again"));
    await m.press("s", () => expect(m.onSetup).toHaveBeenCalled());
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "quit");
    await m.press("\r", () => expect(m.onQuit).toHaveBeenCalled());
  });
});

/** The rows of the open menu, in order, as the headings and labels the frame shows. */
function menuRows(m: { lines(): string[] }): string[] {
  const lines = m.lines();
  const top = lines.findIndex((l) => l.includes("What would you like to do?"));
  const end = lines.findIndex((l, i) => i > top && l.includes("esc close"));
  return lines.slice(top + 2, end - 1).map((l) => l.replace(/^[^│]*│\s?|\s*│.*$/g, "").trim());
}
describe("home: the quit hint", () => {
  it("says Conveno keeps running in the key list", async () => {
    const m = mount({ columns: 100, rows: 40, state: team(2) });
    await flush();
    await m.press("?", () => expect(m.frame()).toContain("All the keys"));
    expect(m.frame()).toContain("quit (Conveno keeps running)");
    expect(m.frame()).not.toContain("your tools keep running");
  });

  it("fits the key list at small sizes", async () => {
    for (const [columns, rows] of [
      [60, 20],
      [40, 15],
    ] as const) {
      const m = mount({ columns, rows, state: team(2) });
      await flush();
      await m.press("?", () => expect(m.frame()).toContain("All the keys"));
      for (const l of m.lines()) expect(cellWidth(l)).toBeLessThanOrEqual(columns);
      m.r.unmount();
    }
  });
});

describe("home: the menu groups", () => {
  const empty = ["Start a helper", "Show all the activity", "Your tools", "Helper settings"];
  it("leaves out This session on empty home", async () => {
    const m = mount({ rows: 40, state: {} });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    const f = m.frame();
    expect(f).not.toContain("This session");
    expect(f).not.toContain("Send a message");
    for (const l of empty) expect(f).toContain(l);
    expect(f).toContain("Update Conveno");
  });

  it("shows This session for a normal session, with Remove but not Stop", async () => {
    const m = mount({ rows: 40, state: team(2) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    const f = m.frame();
    expect(f).not.toContain("Put in charge");
    expect(f).toContain("Remove this session");
    expect(f).not.toContain("Stop this helper");
  });

  it("shows Stop only for a helper on this computer", async () => {
    const m = mount({
      rows: 40,
      state: {
        sessions: [fakeSession(1, { name: "api-fix", spawned: true, helper: true })],
      },
    });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    expect(m.frame()).toContain("Stop this helper");
    expect(m.frame()).toContain("Remove this session");
  });

  it("shows the groups and the Conveno rows in order", async () => {
    const m = mount({
      rows: 40,
      state: { ...team(2), update: { current: "0.2.1", latest: "0.2.2" } },
    });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    const f = m.frame();
    const at = ["This session", "Team", "Settings", "Conveno  "].map((h) => f.indexOf(h));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const own = [
      "Restart Conveno",
      "Stop or start Conveno",
      "Update Conveno",
      "Uninstall Conveno",
      "Quit (Conveno keeps running)",
    ].map((l) => f.indexOf(l));
    expect(own.every((n) => n >= 0)).toBe(true);
    expect([...own].sort((a, b) => a - b)).toEqual(own);
    expect(f).not.toContain("Helper access");
    expect(f).not.toContain("Set up tools");
  });

  it("heads each group once, on its first row, and moves over every row", async () => {
    const m = mount({ rows: 40, state: team(2) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    const rows = menuRows(m);
    // One heading per group, never a row of its own.
    for (const h of ["This session", "Team", "Settings", "Conveno"]) {
      expect(rows.filter((r) => r.startsWith(h)).length).toBe(1);
    }
    expect(rows.some((r) => /^(This session|Team|Settings|Conveno)$/.test(r))).toBe(false);
    // Down from the last row of a group lands on the first of the next.
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Show details/));
    for (let i = 0; i < 3; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Start a helper/));
  });

  it("filters across groups and keeps each match's heading", async () => {
    const m = mount({ rows: 40, state: team(2) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    await type(m, "re");
    const f = m.frame();
    expect(f).toContain("Rename");
    expect(f).toContain("Remove this session");
    expect(f).not.toContain("Send a message");
    expect(f).toMatch(/This session\s+› Rename/);
    await type(m, "zzz");
    expect(m.frame()).toContain("Nothing matches.");
  });

  it("finds the service rows by words it does not show", async () => {
    for (const [word, rows] of [
      ["restart", ["Restart Conveno", "Stop or start Conveno"]],
      ["daemon", ["Restart Conveno", "Stop or start Conveno"]],
      ["service", ["Restart Conveno", "Stop or start Conveno"]],
      ["background", ["Restart Conveno", "Stop or start Conveno"]],
      ["version", ["Stop or start Conveno", "Update Conveno"]],
    ] as const) {
      const m = mount({ rows: 40, state: team(2) });
      await flush();
      await m.press("/", () => expect(m.frame()).toContain("What would you like"));
      await type(m, word);
      for (const r of rows) expect(m.frame()).toContain(r);
      expect(m.frame()).not.toContain("Uninstall Conveno");
      expect(m.frame()).not.toContain("daemon background");
      m.r.unmount();
    }
  });

  it("restarts from the menu and shows the result", async () => {
    const restartService = vi.fn(async () => undefined);
    const m = mount({
      state: team(2),
      actions: { pauseService: async () => undefined, resumeService: async () => undefined },
      deps: fakeDeps({ restartService }),
    });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "restart");
    await m.press("\r", () => expect(m.frame()).toContain("Conveno restarted."));
    expect(restartService).toHaveBeenCalledTimes(1);
    await m.press(ESC, () => expect(m.frame()).not.toContain("Conveno restarted."));
    expect(m.frame()).toContain("What would you like");
  });

  it("says nothing about the service when quit during an uninstall or a restart", async () => {
    for (const [query, keys] of [
      ["restart", ["\r"]],
      ["uninstall", ["\r", "y"]],
    ] as const) {
      const never = () => new Promise<void>(() => undefined);
      const m = mount({
        state: team(2),
        actions: { pauseService: async () => undefined },
        deps: fakeDeps({ restartService: never, stopService: never }),
      });
      await flush();
      await m.press("/", () => expect(m.frame()).toContain("What would you like"));
      await type(m, query);
      for (const k of keys) {
        m.r.stdin.write(k);
        await flush(5);
      }
      await vi.waitFor(() => expect(m.frame()).toMatch(/Restarting|Removing/));
      await m.press("\x03", () => expect(m.onQuit).toHaveBeenCalledWith(""));
      m.r.unmount();
    }
  });

  it("keeps every shortcut on its row", async () => {
    const m = mount({
      rows: 40,
      state: { ...team(2), update: { current: "0.2.1", latest: "0.2.2" } },
    });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("This session"));
    const f = m.frame();
    const hints: Record<string, string> = {
      "Send a message": "enter",
      "Show details": "space",
      Rename: "r",
      "Remove this session": "x",
      "Start a helper": "n",
      "Show all the activity": "a",
      "Your tools": "c",
      "Update Conveno": "u",
      "Quit (Conveno keeps running)": "q",
    };
    for (const [label, key] of Object.entries(hints)) {
      expect(f.split("\n").find((l) => l.includes(label))).toMatch(
        new RegExp(`${label.replace(/[()]/g, "\\$&")}\\s+${key}\\b`),
      );
    }
  });

  it("opens Helper settings with its three rows, and each opens its screen", async () => {
    const m = mount({ rows: 40, state: team(2) });
    await flush();
    for (const [downs, title] of [
      [0, "╭─ Helper access"],
      [1, "╭─ Helper models"],
      [2, "╭─ Helper downloads"],
    ] as const) {
      await m.press("/", () => expect(m.frame()).toContain("What would you like"));
      await type(m, "helper settings");
      await m.press("\r", () => expect(m.frame()).toContain("╭─ Helper settings"));
      for (const w of ["Helper access", "Helper models", "Helper downloads"]) {
        expect(m.frame()).toContain(w);
      }
      // Opened over the menu, so Esc goes back and the key bar says so.
      expect(m.frame()).toContain("enter pick · esc back");
      expect(m.frame()).not.toContain("esc close");
      for (let i = 0; i < downs; i++) await m.press(DOWN, () => undefined);
      await m.press("\r", () => expect(m.frame()).toContain(title));
      await m.press(ESC, () => expect(m.frame()).not.toContain(title));
      expect(m.frame()).toContain("╭─ Helper settings");
      await m.press(ESC, () => expect(m.frame()).not.toContain("╭─ Helper settings"));
      await m.press(ESC, () => expect(m.frame()).not.toContain("What would you like"));
    }
  });

  it("fits the full menu at 80x24 and 80x25 for a helper, and 120x30", async () => {
    for (const [columns, rows] of [
      [80, 24],
      [80, 25],
      [120, 30],
    ] as const) {
      const m = mount({
        columns,
        rows,
        state: {
          sessions: [fakeSession(1, { name: "api-fix", spawned: true, helper: true })],
        },
      });
      await flush();
      await m.press("/", () => expect(m.frame()).toContain("What would you like"));
      const f = m.frame();
      for (const l of [
        "Send a message",
        "Stop this helper",
        "Remove this session",
        "Show all the activity",
        "Helper settings",
        "Other computers",
        "Restart Conveno",
        "Stop or start Conveno",
        "Update Conveno",
        "Uninstall Conveno",
        "Quit (Conveno keeps running)",
      ]) {
        expect(f, `${columns}x${rows} ${l}`).toContain(l);
      }
    }
  });
});

describe("home: the mouse", () => {
  it("selects a row with a click and opens the message dialog on a double-click", async () => {
    const m = mount({ state: team(6) });
    await flush();
    await m.click("Grok Build docs");
    await vi.waitFor(() =>
      expect(m.lines().find((l) => l.includes("Grok Build docs"))).toContain("›"),
    );
    await m.press("m", () => expect(m.frame()).toContain("Message Grok Build"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Message Grok Build"));
    // A helper's row opens its last answer; the window row above took a message.
    await m.click("OpenCode login-page", true);
    await vi.waitFor(() => expect(m.frame()).toContain("It has not answered yet."));
  });

  it.each([
    [100, 30, 6],
    [140, 40, 6],
    [60, 24, 6],
    [100, 20, 14],
    [140, 24, 14],
    [110, 18, 14],
  ])(
    "does nothing on a click on the count in the Sessions border at %ix%i",
    async (columns, rows, n) => {
      const m = mount({ columns, rows, state: team(n) });
      await flush();
      for (let i = 0; i < n; i++) {
        m.r.stdin.write(DOWN);
        await flush(2);
      }
      await flush();
      const before = m.lines().find((l) => l.includes("› ")) ?? "";
      const ls = m.lines();
      const label = `↑↓ ${n}`;
      const row = ls.findIndex((l) => l.includes(label));
      const col = cellWidth((ls[row] as string).slice(0, (ls[row] as string).indexOf(label)));
      for (let x = col - 1; x < col + label.length + 2; x++) {
        m.hub.dispatch({
          kind: "press",
          button: "left",
          x,
          y: row,
          delta: 0,
          shift: false,
          alt: false,
          ctrl: false,
        });
        await flush();
      }
      await flush();
      expect(m.lines().find((l) => l.includes("› ")) ?? "").toBe(before);
    },
  );

  it.each([
    [100, 30, 100, 44, 30, true],
    [100, 30, 150, 44, 30, true],
    [100, 24, 150, 50, 14, true],
    [100, 18, 150, 50, 8, false],
    [80, 24, 120, 40, 14, true],
  ])(
    "scrolls the activity back down after the window grows %ix%i to %ix%i",
    async (c0, r0, c1, r1, count, wheelDown) => {
      const many = Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        at: new Date(2026, 10, 27, 12, i).getTime(),
        text: `line ${i + 1}`,
      }));
      const m = mount({ columns: c0, rows: r0, state: { ...team(5), activity: many } });
      await flush();
      const wheel = async (text: string, delta: number): Promise<void> => {
        const row = m.lines().findIndex((l) => l.includes(text));
        await hubReady(m.hub, "wheel", 10, row);
        m.hub.dispatch({
          kind: "wheel",
          button: "left",
          x: 10,
          y: row,
          delta,
          shift: false,
          alt: false,
          ctrl: false,
        });
        await flush();
      };
      const last = `line ${count}`;
      expect(m.frame()).toContain(last);
      for (let i = 0; i < 3; i++) await wheel("12:", -1);
      await vi.waitFor(() => expect(m.frame()).not.toContain(last));
      m.r.stdout.resize(c1, r1);
      await flush();
      await vi.waitFor(() => expect(m.lines().length).toBe(r1));
      if (wheelDown) for (let i = 0; i < 10; i++) await wheel("12:", 1);
      await vi.waitFor(() => expect(m.frame()).toContain(last));
      // At the bottom again it follows the newest lines.
      const more = Array.from({ length: 10 }, (_, i) => ({
        id: count + i + 1,
        at: new Date(2026, 10, 27, 13, i).getTime(),
        text: `new ${i + 1}`,
      }));
      m.store.set({ activity: [...many, ...more] });
      await vi.waitFor(() => expect(m.frame()).toContain("new 10"));
    },
  );

  it("moves the selection with the wheel over the table", async () => {
    const m = mount({ state: team(6) });
    await flush();
    const ls = m.lines();
    const row = ls.findIndex((l) => l.includes("Claude Code main"));
    await hubReady(m.hub, "wheel", 10, row);
    m.hub.dispatch({
      kind: "wheel",
      button: "none",
      x: 10,
      y: row,
      delta: 1,
      shift: false,
      alt: false,
      ctrl: false,
    } as never);
    await vi.waitFor(() =>
      expect(m.lines().find((l) => l.includes("Codex api-fix"))).toContain("›"),
    );
  });

  it("wheels past a group heading", async () => {
    const m = mount({ columns: 100, rows: 40, state: team(14) });
    await flush();
    await m.click("job-14");
    await vi.waitFor(() => expect(m.lines().find((l) => l.includes("job-14"))).toContain("›"));
    const row = m.lines().findIndex((l) => l.includes("job-14"));
    await hubReady(m.hub, "wheel", 10, row);
    m.hub.dispatch({
      kind: "wheel",
      button: "none",
      x: 10,
      y: row,
      delta: 1,
      shift: false,
      alt: false,
      ctrl: false,
    } as never);
    await vi.waitFor(() =>
      expect(m.lines().find((l) => l.includes("Claude Code review"))).toContain("›"),
    );
  });
});

describe("home: the mouse under the detail", () => {
  it("closes the peek on a click outside it, without picking the row under the click", async () => {
    const m = mount({ columns: 100, rows: 30, state: team(6) });
    await flush();
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press(" ", () => expect(m.frame()).toContain("esc close"));
    const ls = m.lines();
    const row = ls.findIndex((l) => l.includes("Claude Code main"));
    const col = (ls[row] as string).indexOf("Claude Code main") + 1;
    await hubReady(m.hub, "click", col, row);
    m.hub.dispatch({
      kind: "press",
      button: "left",
      x: col,
      y: row,
      delta: 0,
      shift: false,
      alt: false,
      ctrl: false,
    });
    await vi.waitFor(() => expect(m.frame()).not.toContain("esc close"));
    expect(m.lines().find((l) => l.includes("Claude Code main"))).not.toContain("›");
    expect(m.lines().find((l) => l.includes("Codex api-fix"))).toContain("›");
  });
});

describe("home: problems and the fix", () => {
  const setup: AppState["setup"] = {
    clis: [{ cli: "codex", label: "Codex", status: "needs-update" }],
    health: [{ level: "warn", text: "Codex needs an update", fixId: "init:codex" }],
  };

  it("words the problems line", () => {
    expect(problemLine([])).toBe("");
    expect(problemLine([{ fixId: "a", label: "Codex" }])).toBe("Codex needs a quick fix. Press f.");
    expect(
      problemLine([
        { fixId: "a", label: "Codex" },
        { fixId: "b", label: "Grok Build" },
      ]),
    ).toBe("Codex and Grok Build need a quick fix. Press f.");
    expect(problemsOf(setup)).toEqual([{ fixId: "init:codex", label: "Codex" }]);
  });

  it("shows the problem over the key bar and opens the fix as a dialog on f", async () => {
    const m = mount({ state: { ...team(2), setup } });
    await flush();
    const ls = m.lines();
    expect(ls[ls.length - 2]).toContain("Codex needs a quick");
    expect(ls[ls.length - 1]).toContain("f fix");
    await m.press("f", () => expect(m.frame()).toContain("╭─ Fix"));
  });

  it("says there is nothing to fix when f has nothing to do", async () => {
    const m = mount({ state: team(2) });
    await flush();
    await m.press("f", () => expect(m.frame()).toContain("Nothing here needs a fix."));
  });

  it("asks before uninstalling, Keep the default, and removes on a click on Remove", async () => {
    const removeSetup = vi.fn(async () => undefined);
    const m = mount({ state: team(2), deps: fakeDeps({ removeSetup }) });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "uninstall");
    await m.press("\r", () => expect(m.frame()).toContain("Remove Conveno?"));
    expect(m.frame()).toContain("[ Keep Conveno (n) ]");
    // Keep goes back to the menu and changes nothing.
    await m.press("\r", () => expect(m.frame()).not.toContain("Remove Conveno?"));
    expect(m.frame()).toContain("What would you like");
    expect(removeSetup).not.toHaveBeenCalled();
    await m.press("\r", () => expect(m.frame()).toContain("Remove Conveno?"));
    await m.click("Remove it (y)");
    await vi.waitFor(() => expect(removeSetup).toHaveBeenCalled());
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno is removed."));
  });
});

describe("clock", () => {
  const now = new Date(2026, 11, 3, 15, 0).getTime();
  it("shows the time for today, and a day for older entries", () => {
    expect(clock(new Date(2026, 11, 3, 9, 5).getTime(), now)).toBe("09:05");
    expect(clock(new Date(2026, 11, 2, 14, 5).getTime(), now)).toBe("yesterday 14:05");
    expect(clock(new Date(2026, 10, 28, 14, 5).getTime(), now)).toBe("Nov 28 14:05");
  });
});

describe("home: keys that arrive together", () => {
  it("moves the selection once per arrow when four come in one write", async () => {
    const m = mount({ state: team(8), columns: 120, rows: 30 });
    await flush();
    const first = m.lines().findIndex((l) => /› /.test(l));
    m.r.stdin.write(DOWN.repeat(4));
    await flush();
    const now = m.lines().findIndex((l) => /› /.test(l));
    expect(now - first).toBe(4);
    m.r.stdin.write(UP.repeat(2));
    await flush();
    expect(m.lines().findIndex((l) => /› /.test(l)) - first).toBe(2);
  });
});

describe("home: the table columns", () => {
  it("has SESSION, STATE and AGE, and never a MODEL column", async () => {
    for (const columns of [100, 140]) {
      const m = mount({ state: { sessions: fleet(6) }, columns, rows: 30 });
      await flush();
      const head = m.lines().find((l) => l.includes("STATE")) ?? "";
      expect(head).toContain("SESSION");
      expect(head).toContain("AGE");
      expect(head).not.toContain("MODEL");
      expect(m.frame()).not.toContain("kimi-k2");
    }
  });
});

describe("home: ASCII mode", () => {
  const OUTSIDE = /[\u0080-\uffff]/;
  it("draws only plain characters on the page and in each dialog", async () => {
    const m = mount({
      state: { ...team(14), account: { signedIn: true, checked: true, plan: "pro" } as never },
      ascii: true,
      columns: 140,
      rows: 40,
    });
    await flush();
    expect(m.frame()).not.toMatch(OUTSIDE);
    for (const key of ["a", "/", "?", "c", " "]) {
      await m.press(key, () => expect(m.frame()).not.toBe(""));
      await flush();
      const bad = m.lines().filter((l) => OUTSIDE.test(l));
      expect(bad, `after "${key}"`).toEqual([]);
      await m.press(ESC, () => undefined);
      await flush();
    }
  });
});

describe("home: Other computers when the lists do not match", () => {
  it("keeps the dialog's bottom edge at 60 by 20", async () => {
    const device = (name: string, self: boolean) => ({
      deviceId: `id-${name}`,
      name,
      fingerprint: "ab:cd",
      self,
      online: true,
      sessions: 2,
    });
    const m = mount({
      state: {
        account: { signedIn: true, checked: true, plan: "pro" } as never,
        relay: {
          state: "connected",
          device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
          peers: [],
        } as never,
        devices: {
          devices: [device("desk", true), device("laptop", false)],
          conflict: { kind: "not_prefix", detail: "x", relay: { head: "a".repeat(64), length: 3 } },
        } as never,
        sessions: fleet(3),
      },
      columns: 60,
      rows: 20,
    });
    await flush();
    await m.press("/", () => expect(m.frame()).toContain("What would you like"));
    await type(m, "other computers");
    await m.press("\r", () => expect(m.frame()).toContain("lists don't match"));
    const ls = m.lines();
    const keys = ls.findIndex((l) => l.includes("f fix"));
    expect(keys).toBeGreaterThan(0);
    expect(ls[keys + 1]).toMatch(/^ ╰─+╯/);
  });
});

describe("the header at the computer limit", () => {
  it("says the limit is reached when the relay turned this computer away", async () => {
    const relay = (state: string) =>
      ({
        state,
        device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
        peers: [],
      }) as never;
    const limited = mount({
      state: {
        account: { signedIn: true, checked: true, plan: "free" } as never,
        relay: relay("device_limit"),
      },
      columns: 120,
      rows: 30,
    });
    await flush();
    expect(limited.frame()).toContain("running · computer limit reached");
    const free = mount({
      state: {
        account: { signedIn: true, checked: true, plan: "free" } as never,
        relay: relay("unpaired"),
      },
      columns: 120,
      rows: 30,
    });
    await flush();
    expect(free.frame()).not.toContain("limit");
  });
});

describe("home: the details dialog", () => {
  it("says idle, not waking up, for a session that hit its limit", async () => {
    const stopped = fakeSession(1, {
      name: "main",
      unreadCount: 7,
      wakeStopped: { reason: "hourly", since: new Date(2026, 10, 27, 14, 0).toISOString() },
    });
    const m = mount({ columns: 100, rows: 30, state: { sessions: [stopped] } });
    await flush();
    await m.press(" ", () => expect(m.frame()).toContain("Not waking itself"));
    expect(m.frame()).toContain("idle · 7 unread");
    expect(m.frame()).not.toContain("waking up");
  });
});

describe("home: away and closed sessions", () => {
  const at = (h: number, m: number) => new Date(2026, 10, 27, h, m).getTime();
  const iso = (h: number, m: number) => new Date(at(h, m)).toISOString();
  const main = (over: Record<string, unknown> = {}) => fakeSession(1, { name: "main", ...over });
  const helper = (over: Record<string, unknown> = {}) =>
    fakeSession(2, {
      cli: "codex",
      name: "api-fix",
      helper: true,
      deliveryTier: "acp",
      startedBy: sid(1) as never,
      startedByName: "main" as never,
      ...over,
    });

  it("shows an away session with the time it went away, and a closed one as closed", async () => {
    const m = mount({
      state: { sessions: [main({ awaySince: iso(14, 2) }), helper({ awaySince: iso(14, 5) })] },
      now: () => at(14, 3),
      columns: 120,
    });
    await flush();
    expect(m.frame()).toMatch(/Claude Code main\s+away since 14:02/);
    expect(m.frame()).toContain("away since 14:05");
    const closed = mount({
      state: { sessions: [main({ status: "offline" }), helper()] },
      now: () => at(14, 3),
      columns: 120,
    });
    await flush();
    expect(closed.frame()).toMatch(/Claude Code main\s+closed/);
  });

  it("has no banner and no role for a session that is away or closed", async () => {
    const m = mount({
      state: { sessions: [main({ awaySince: iso(14, 2) }), helper()] },
      now: () => at(14, 30),
      columns: 120,
    });
    await flush();
    expect(m.frame()).not.toMatch(/\blead\b|in charge|keep waiting/);
    await m.press(" ", () => expect(m.frame()).toContain("away since 14:02"));
    expect(m.frame()).not.toContain("role");
  });

  it("dims an away row", async () => {
    const m = mount({
      state: { sessions: [main(), helper({ awaySince: iso(14, 2) })] },
      now: () => at(14, 3),
      columns: 120,
    });
    await flush();
    // colour is off in the harness, so check the state text and that the helper keeps its row
    expect(m.frame()).toMatch(/Codex api-fix.*away since 14:02/);
  });

  it("says plainly on the screen when a limit stopped a session, and not for a quick-wake stop", async () => {
    const m = mount({
      state: {
        sessions: [
          main({ wakeStopped: { reason: "hourly", since: new Date(2026, 10, 27).toISOString() } }),
          helper(),
        ],
      },
      columns: 120,
    });
    await flush();
    const text = m.frame();
    expect(text).toContain("Claude Code stopped waking");
    expect(text).toContain("Type in its window");
    expect(text).toContain("the limit in Settings.");
    const quick = mount({
      state: {
        sessions: [
          main({
            wakeStopped: { reason: "quick_wakes", since: new Date(2026, 10, 27).toISOString() },
          }),
          helper(),
        ],
      },
      columns: 120,
    });
    await flush();
    expect(quick.frame()).not.toContain("stopped waking itself:");
  });

  it("says a session on another computer waits for you there, and cannot be answered here", async () => {
    const remote = fakeSession(3, {
      name: "studio:api-fix",
      cli: "codex",
      remote: true,
      deviceName: "studio",
      waitingForYou: true,
      status: "waiting_on_question",
    } as never);
    const m = mount({ state: { sessions: [main(), remote] }, columns: 120 });
    await flush();
    expect(m.frame()).toMatch(/Codex api-fix\s+waiting for you on studio/);
    expect(m.lines()[0]).toContain("1 need you");
    await m.press(DOWN, m.selected("Codex api-fix"));
    await m.press("y", () => expect(m.frame()).toContain("is waiting for you"));
    expect(m.frame()).not.toContain("Needs you");
  });
});

describe("the header when no other computer is linked", () => {
  it("does not say other computers are connected when this one is alone", async () => {
    const relay = (peers: unknown[]) =>
      ({
        state: "connected",
        device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
        peers,
      }) as never;
    const alone = mount({
      state: { account: { signedIn: true, checked: true, plan: "pro" } as never, relay: relay([]) },
      columns: 120,
      rows: 30,
    });
    await flush();
    expect(alone.frame()).toContain("not linked yet");
    expect(alone.frame()).not.toContain("other computers connected");
  });
});

describe("the header when signed out", () => {
  it("says signed out when the login ended", async () => {
    const m = mount({
      state: {
        account: { signedIn: false, checked: true, expired: true } as never,
        relay: {
          state: "logged_out",
          device: { deviceId: "id-desk", name: "desk", fingerprint: "ab:cd" },
          peers: [],
        } as never,
      },
      columns: 120,
      rows: 30,
    });
    await flush();
    expect(m.frame()).toContain("signed out");
  });
});
