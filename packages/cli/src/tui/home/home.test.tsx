import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { createManualTicker } from "../kit/ticker.js";
import { flush, pressUntil } from "../test-helpers.js";
import type { HomeDeps } from "./deps.js";
import { fakeSession, fakeStore, sid } from "./fixtures.js";
import { Home } from "./Home.js";
import { filterMenu, MENU_ITEMS } from "./menu.js";
import { problemLine, problemsOf } from "./util.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";

function fakeDeps(over: Partial<HomeDeps> = {}): HomeDeps {
  return {
    signIn: async () => undefined,
    signOut: async () => undefined,
    stopService: async () => undefined,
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
  motion?: boolean;
}

function mount(opts: Mount = {}) {
  const store = fakeStore(opts.state ?? {}, opts.actions ?? {});
  const ticker = createManualTicker();
  const onQuit = vi.fn();
  const onSetup = vi.fn();
  const deps = opts.deps ?? fakeDeps();
  const size = { columns: opts.columns ?? 100, rows: opts.rows ?? 30 };
  const r = render(
    <Kit ascii={opts.ascii ?? false} motion={opts.motion ?? false} ticker={ticker}>
      <Home store={store} deps={deps} size={size} onSetup={onSetup} onQuit={onQuit} />
    </Kit>,
  );
  const frame = (): string => r.lastFrame() ?? "";
  const press = (key: string, check: () => void) => pressUntil(r.stdin, key, check);
  return { r, store, ticker, onQuit, onSetup, deps, frame, press };
}

/** Type one key at a time, like a person. */
async function type(m: { r: { stdin: { write(s: string): void } } }, text: string): Promise<void> {
  for (const ch of text) {
    m.r.stdin.write(ch);
    await flush(2);
  }
}

const three = () => [
  fakeSession(1, { cli: "claude", isOrchestrator: true, status: "busy" }),
  fakeSession(2, { cli: "codex", name: "api-fix", status: "busy" }),
  fakeSession(3, { cli: "grok", name: "docs", unreadCount: 1 }),
];

describe("home: the board", () => {
  it("shows an empty state with no sessions", () => {
    const { frame } = mount();
    expect(frame()).toContain("No AI tools open yet.");
    expect(frame()).toContain("Open any connected tool and it shows up here.");
    expect(frame()).toContain("this computer · 0 open");
    expect(frame()).not.toContain("╭─");
  });

  it("shows a worker's model after its tool, cut to fit", () => {
    const { frame } = mount({
      state: {
        sessions: [
          fakeSession(1, { cli: "codex", name: "api", model: "gpt-5 · high" }),
          fakeSession(2, { cli: "grok", name: "docs", model: "x".repeat(120) }),
        ],
      },
    });
    expect(frame()).toContain("gpt-5 · high");
    expect(frame()).not.toContain("x".repeat(60));
  });

  it("shows one session without a lead and says how to pick one", () => {
    const { frame } = mount({
      state: { sessions: [fakeSession(1, { cli: "codex", name: "api" })] },
    });
    expect(frame()).toContain("Codex");
    expect(frame()).toContain("api");
    expect(frame()).toContain("idle");
    expect(frame()).toContain("No one's in charge. Press l to pick one.");
    expect(frame()).not.toContain("◆");
  });

  it("joins three sessions to the lead with wires and shows a state word on each", () => {
    const { frame } = mount({ state: { sessions: three() } });
    const f = frame();
    expect(f).toContain("◆ Claude Code");
    expect(f).toContain("Codex");
    expect(f).toContain("Grok Build");
    expect(f).toContain("working");
    expect(f).toContain("waking up");
    expect(f).toContain("this computer · 3 open");
    expect(f).not.toContain("No one is in charge");
    // The lead's wire reaches the trunk, and a branch leaves it for each card.
    expect(f).toMatch(/worker-1 +│─+┤/);
    expect(f).toMatch(/╭─+│ {3}api-fix/);
    expect(f).toMatch(/╰─+│ {3}docs/);
  });

  it("says a message waits for the next prompt when nothing can wake the session", () => {
    const { frame } = mount({
      state: {
        sessions: [
          fakeSession(1, { cli: "codex", name: "cold", unreadCount: 1, wakeable: false }),
          fakeSession(2, { cli: "claude", name: "warm", unreadCount: 1, wakeable: true }),
        ],
      },
    });
    expect(frame()).toContain("on next prompt");
    expect(frame()).toContain("waking up");
  });

  it("uses the ASCII twins when the terminal needs them", () => {
    const { frame } = mount({ state: { sessions: three() }, ascii: true });
    expect(frame()).toContain("* Claude Code");
    expect(frame()).not.toMatch(/[╭─│◆]/);
  });

  it("says what a remote session is on, and counts the other computers", () => {
    const { frame } = mount({
      state: {
        sessions: [
          fakeSession(1, { isOrchestrator: true }),
          fakeSession(2, {
            cli: "codex",
            remote: true,
            deviceName: "work-laptop",
            name: "work-laptop:api",
          }),
        ],
      },
    });
    expect(frame()).toContain("on work-laptop · idle");
    expect(frame()).toContain("this computer · 1 open · 1 on other computers");
    // The computer's name is not part of the short name.
    expect(frame()).not.toContain("work-laptop:api");
  });

  it("names the activity, newest last", () => {
    const at = new Date(2026, 10, 27, 12, 4).getTime();
    const { frame } = mount({
      state: {
        sessions: three(),
        activity: [
          { id: 1, at, text: 'Claude Code → Codex "run the tests in api/"' },
          { id: 2, at, text: "Codex woke up" },
        ],
      },
    });
    const lines = frame().split("\n");
    const a = lines.findIndex((l) =>
      l.includes('12:04  Claude Code → Codex "run the tests in api/"'),
    );
    const b = lines.findIndex((l) => l.includes("12:04  Codex woke up"));
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a + 1);
  });

  it("scrolls twelve sessions and counts the rest", async () => {
    const sessions = [
      fakeSession(1, { isOrchestrator: true }),
      ...Array.from({ length: 11 }, (_, i) =>
        fakeSession(i + 2, { cli: "codex", name: `job-${i + 2}` }),
      ),
    ];
    // Wide and short: room for a few cards only.
    const m = mount({ state: { sessions }, rows: 22 });
    expect(m.frame()).toContain("job-2");
    expect(m.frame()).toMatch(/\+\d+ more/);
    expect(m.frame()).not.toContain("job-12");
    // Walk down to the last one: the list follows, and says what is above.
    for (let i = 0; i < 11; i++) {
      m.r.stdin.write(DOWN);
      await flush(2);
    }
    await vi.waitFor(() => expect(m.frame()).toContain("job-12"));
    expect(m.frame()).not.toContain("job-2 ");
    expect(m.frame()).toMatch(/\d+ above/);
    expect(m.frame()).not.toMatch(/\+\d+ more/);
  });

  it("stacks the cards in compact, with short wires", () => {
    const { frame } = mount({ state: { sessions: three() }, columns: 70, rows: 40 });
    const lines = frame().split("\n");
    const lead = lines.findIndex((l) => l.includes("◆ Claude Code"));
    const codex = lines.findIndex((l) => l.includes("Codex"));
    expect(lead).toBeGreaterThan(0);
    expect(codex).toBeGreaterThan(lead);
    expect(frame()).toMatch(/├──│/);
    expect(frame()).toMatch(/╰──│/);
  });

  it("asks for a wider window under 60 columns", () => {
    const { frame } = mount({ state: { sessions: three() }, columns: 50 });
    expect(frame()).toBe("Make the window a bit wider");
  });

  it("keeps long names inside their cards", () => {
    const { frame } = mount({
      state: {
        sessions: [
          fakeSession(1, { name: "a-really-long-session-name-that-keeps-going-and-going-forever" }),
        ],
      },
      columns: 80,
    });
    for (const line of frame().split("\n")) expect([...line].length).toBeLessThanOrEqual(80);
  });
});

describe("home: a message runs along the wires", () => {
  const count = (frame: string, glyph: string): number =>
    [...frame].filter((c) => c === glyph).length;

  it("steps a dot from the sender to the recipient, then it is gone", async () => {
    const m = mount({ state: { sessions: three() }, motion: true });
    await flush();
    // The mark in the top line has a point of its own.
    const base = count(m.frame(), "●");
    m.store.set({ lastMessage: { id: "m1", from: sid(1), to: sid(2), at: 0 } });
    await flush();
    m.ticker.step(1);
    await flush();
    expect(count(m.frame(), "●")).toBe(base + 1);
    // It is on the lead's wire first.
    const row = m
      .frame()
      .split("\n")
      .find((l) => l.includes("worker-1"));
    expect(row).toMatch(/│─*●?─*┼|●/);
    // Many ticks later it has arrived and gone.
    m.ticker.step(40);
    await flush();
    expect(count(m.frame(), "●")).toBe(base);
  });

  it("moves one cell a tick", async () => {
    const m = mount({ state: { sessions: three() }, motion: true });
    await flush();
    m.store.set({ lastMessage: { id: "m1", from: sid(1), to: sid(2), at: 0 } });
    await flush();
    const where = (): string => {
      const lines = m.frame().split("\n");
      const y = lines.findIndex((l, i) => i > 1 && l.includes("●"));
      return `${y}:${lines[y]?.indexOf("●")}`;
    };
    m.ticker.step(1);
    await flush();
    const first = where();
    m.ticker.step(1);
    await flush();
    const second = where();
    expect(second).not.toBe(first);
    const [y1, x1] = first.split(":").map(Number) as [number, number];
    const [y2, x2] = second.split(":").map(Number) as [number, number];
    expect(Math.abs(y2 - y1) + Math.abs(x2 - x1)).toBe(1);
  });

  it("goes through the lead's junction when neither is the lead", async () => {
    const m = mount({ state: { sessions: three() }, motion: true });
    await flush();
    const base = count(m.frame(), "●");
    m.store.set({ lastMessage: { id: "m2", from: sid(2), to: sid(3), at: 0 } });
    await flush();
    const seen = new Set<number>();
    for (let i = 0; i < 40; i++) {
      m.ticker.step(1);
      await flush(2);
      const lines = m.frame().split("\n");
      lines.forEach((l, y) => {
        if (y > 1 && l.includes("●") && count(l, "●") === 1) seen.add(y);
      });
    }
    // It travelled across more than one row, and it ended.
    expect(seen.size).toBeGreaterThan(2);
    expect(count(m.frame(), "●")).toBe(base);
  });

  it("shows no dot at all without motion", async () => {
    const m = mount({ state: { sessions: three() }, motion: false });
    await flush();
    const base = count(m.frame(), "●");
    m.store.set({ lastMessage: { id: "m1", from: sid(1), to: sid(2), at: 0 } });
    await flush();
    m.ticker.step(2);
    await flush();
    expect(count(m.frame(), "●")).toBe(base);
  });
});

describe("home: keys", () => {
  it("sends a message to the card you picked", async () => {
    const send = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { send } });
    await m.press(DOWN, () => expect(m.frame()).toContain("Codex"));
    await m.press("m", () => expect(m.frame()).toContain("To Codex"));
    await type(m, "run the tests");
    await vi.waitFor(() => expect(m.frame()).toContain("run the tests"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("api-fix", "run the tests"));
    await vi.waitFor(() => expect(m.frame()).toContain("Sent to Codex."));
    expect(m.frame()).not.toContain("To Codex");
  });

  it("cancels a message with esc", async () => {
    const send = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { send } });
    await m.press("m", () => expect(m.frame()).toContain("To Claude Code"));
    await type(m, "oops");
    await m.press(ESC, () => expect(m.frame()).not.toContain("To Claude Code"));
    expect(send).not.toHaveBeenCalled();
  });

  it("says so when a message fails", async () => {
    const send = vi.fn(async () => {
      throw new Error("Codex is not reachable right now.");
    });
    const m = mount({ state: { sessions: three() }, actions: { send } });
    await m.press("m", () => expect(m.frame()).toContain("To Claude Code"));
    await type(m, "hi");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Codex is not reachable right now."));
  });

  it("tells you when nobody is open", async () => {
    const m = mount();
    await m.press("m", () => expect(m.frame()).toContain("Nobody is open yet."));
  });

  it("asks before putting the picked card in charge, then does it on y", async () => {
    const setLead = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { setLead } });
    await m.press(DOWN, () => expect(m.frame()).toContain("Codex"));
    await m.press("l", () => expect(m.frame()).toContain("Make Codex the lead? y/n"));
    expect(setLead).not.toHaveBeenCalled();
    await m.press("y", () => expect(setLead).toHaveBeenCalledWith(sid(2)));
    await vi.waitFor(() => expect(m.frame()).toContain("Codex is in charge now."));
  });

  it("changes nothing when the lead question is answered n or esc", async () => {
    const setLead = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { setLead } });
    await m.press(DOWN, () => expect(m.frame()).toContain("Codex"));
    await m.press("l", () => expect(m.frame()).toContain("y/n"));
    await m.press("n", () => expect(m.frame()).not.toContain("y/n"));
    await m.press("l", () => expect(m.frame()).toContain("y/n"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("y/n"));
    expect(setLead).not.toHaveBeenCalled();
  });

  it("lists x remove in the key bar", async () => {
    const m = mount({ state: { sessions: three() } });
    await flush(2);
    expect(m.frame()).toMatch(/x\s+remove/);
  });

  it("says when the card is already the lead, and does nothing", async () => {
    const setLead = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { setLead } });
    await m.press("l", () => expect(m.frame()).toContain("Claude Code is already in charge."));
    expect(setLead).not.toHaveBeenCalled();
  });

  it("renames the picked card, starting from its name", async () => {
    const rename = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { rename } });
    await m.press(DOWN, () => expect(m.frame()).toContain("Codex"));
    await m.press("r", () => expect(m.frame()).toContain("New name for Codex"));
    await vi.waitFor(() => expect(m.frame()).toContain("api-fix"));
    m.r.stdin.write("\x15");
    await flush();
    await type(m, "checks");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(rename).toHaveBeenCalledWith(sid(2), "checks"));
    await vi.waitFor(() => expect(m.frame()).toContain("Renamed to checks."));
  });

  it("will not take a name the daemon would refuse", async () => {
    const rename = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { rename } });
    await m.press("r", () => expect(m.frame()).toContain("New name for Claude Code"));
    m.r.stdin.write("\x15");
    await flush();
    await type(m, "Bad Name");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Use lowercase letters"));
    expect(rename).not.toHaveBeenCalled();
  });

  it("will not rename a session on another computer", async () => {
    const m = mount({
      state: {
        sessions: [fakeSession(1, { remote: true, deviceName: "laptop", name: "laptop:x" })],
      },
    });
    await m.press("r", () => expect(m.frame()).toContain("Rename it there."));
  });

  it("asks before removing the picked session, then removes it on y", async () => {
    const remove = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { remove } });
    await m.press(DOWN, () => expect(m.frame()).toContain("Codex"));
    await m.press("x", () =>
      expect(m.frame()).toContain("Remove api-fix from the list? Its unread messages go too. y/n"),
    );
    expect(remove).not.toHaveBeenCalled();
    await m.press("y", () => expect(remove).toHaveBeenCalledWith(sid(2)));
    await vi.waitFor(() => expect(m.frame()).toContain("Removed api-fix."));
  });

  it("removes nothing when the answer is n or esc", async () => {
    const remove = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { remove } });
    await m.press("x", () => expect(m.frame()).toContain("y/n"));
    await m.press("n", () => expect(m.frame()).not.toContain("y/n"));
    await m.press("x", () => expect(m.frame()).toContain("y/n"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("y/n"));
    expect(remove).not.toHaveBeenCalled();
  });

  it("will not remove a session on another computer", async () => {
    const m = mount({
      state: {
        sessions: [fakeSession(1, { remote: true, deviceName: "laptop", name: "laptop:x" })],
      },
    });
    await m.press("x", () => expect(m.frame()).toContain("Remove it there."));
  });

  it("lists the key in ? and the action in the menu", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("?", () => expect(m.frame()).toContain("take it off the list"));
    expect(filterMenu(MENU_ITEMS, "remove")[0]?.label).toBe("Remove this session");
  });

  it("moves with the arrows: left goes to the lead, right to the others", async () => {
    const m = mount({ state: { sessions: three() } });
    // The lead starts picked: its card has the accent border, so check with a message box.
    await m.press(RIGHT, () => undefined);
    await m.press("m", () => expect(m.frame()).toContain("To Codex"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("To Codex"));
    await m.press("\x1b[D", () => undefined);
    await m.press("m", () => expect(m.frame()).toContain("To Claude Code"));
  });

  it("quits with q and ctrl+c", async () => {
    const a = mount({ state: { sessions: three() } });
    await a.press("q", () => expect(a.onQuit).toHaveBeenCalled());
    const b = mount();
    await b.press("\x03", () => expect(b.onQuit).toHaveBeenCalled());
  });

  it("shows every key on ?", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("?", () => expect(m.frame()).toContain("All the keys"));
    expect(m.frame()).toContain("put it in charge");
    await m.press("x", () => expect(m.frame()).not.toContain("All the keys"));
  });
});

describe("home: the menu", () => {
  it("filters as you type", () => {
    expect(filterMenu(MENU_ITEMS, "").map((i) => i.label)).toHaveLength(11);
    expect(filterMenu(MENU_ITEMS, "ren")[0]?.id).toBe("rename");
    expect(filterMenu(MENU_ITEMS, "unin")[0]?.id).toBe("uninstall");
    expect(filterMenu(MENU_ITEMS, "oth")[0]?.id).toBe("computers");
    expect(filterMenu(MENU_ITEMS, "zzz")).toEqual([]);
    // "set" finds Set up tools first, then others that contain s, e, t in order.
    expect(filterMenu(MENU_ITEMS, "set")[0]?.id).toBe("setup");
  });

  it("lists the choices, narrows them and runs one", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    for (const label of [
      "Send a message",
      "Put someone in charge",
      "Rename",
      "Set up tools",
      "Worker access",
      "Worker models",
      "Other computers",
      "Account",
      "Uninstall Conveno",
      "Quit",
    ]) {
      expect(m.frame()).toContain(label);
    }
    await type(m, "set up");
    await vi.waitFor(() => expect(m.frame()).not.toContain("Rename"));
    expect(m.frame()).toContain("Set up tools");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.onSetup).toHaveBeenCalled());
  });

  it("worker access: asks level, wait and what then, saves all three and says so", async () => {
    const setWorkerAccess = vi.fn(async () => undefined);
    const m = mount({
      state: { sessions: three() },
      actions: {
        getWorkerAccess: async () => ({ access: "read", unanswered: "deny", waitSec: 60 }),
        setWorkerAccess,
      },
    });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "worker");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("What may background workers do?"));
    expect(m.frame()).toContain("read and search files, list folders");
    expect(m.frame()).toContain("also edit files; commands are asked");
    expect(m.frame()).toContain("anything, no questions");
    // Starts on what is saved (read); pick "Read and edit".
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Read and edit/));
    await m.press("\r", () => expect(m.frame()).toContain("Wait for an answer"));
    expect(m.frame()).toContain("1 min");
    expect(m.frame()).toContain("5 min");
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› 2 min/));
    await m.press("\r", () => expect(m.frame()).toContain("If nobody answers in 2 min"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Allow it/));
    m.r.stdin.write("\r");
    await vi.waitFor(() =>
      expect(setWorkerAccess).toHaveBeenCalledWith({
        access: "edit",
        unanswered: "allow",
        waitSec: 120,
      }),
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Workers now get edit access."));
  });

  it("worker access: full asks nothing more and esc steps back", async () => {
    const setWorkerAccess = vi.fn(async () => undefined);
    const m = mount({ state: { sessions: three() }, actions: { setWorkerAccess } });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "worker");
    await m.press("\r", () => expect(m.frame()).toContain("What may background workers do?"));
    // The default, edit.
    await m.press("\r", () => expect(m.frame()).toContain("Wait for an answer"));
    await m.press(ESC, () => expect(m.frame()).toContain("What may background workers do?"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Everything/));
    m.r.stdin.write("\r");
    await vi.waitFor(() =>
      expect(setWorkerAccess).toHaveBeenCalledWith({
        access: "full",
        unanswered: "deny",
        waitSec: 120,
      }),
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Workers now get full access."));
  });

  it("worker models: opens from the menu and lists the CLIs", async () => {
    const m = mount({
      state: { sessions: three() },
      actions: {
        getWorkerModels: async () => ({
          clis: [{ cli: "claude", name: "Claude Code" }],
          choices: { claude: { model: "sonnet", effort: "high" } },
          menus: {},
        }),
      },
    });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "worker models");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toMatch(/Claude Code\s+sonnet · high/));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Worker models"));
  });

  it("opens with ctrl+p and closes with esc", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("\x10", () => expect(m.frame()).toContain("What would you like to do?"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("What would you like to do?"));
  });

  it("sends a message from the menu to the picked card", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "send");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("To Claude Code"));
  });

  it("quits from the menu", async () => {
    const m = mount();
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "quit");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.onQuit).toHaveBeenCalled());
  });
});

const setup = (): NonNullable<AppState["setup"]> => ({
  clis: [
    { cli: "claude", label: "Claude Code", status: "ready" },
    { cli: "codex", label: "Codex", status: "needs-update", note: "press ⏎ to fix" },
  ],
  health: [
    { level: "ok", text: "Conveno is running" },
    { level: "warn", text: "Codex needs an update", fixId: "init:codex" },
  ],
});

describe("home: problems and the fix", () => {
  it("words the problems line", () => {
    const p = problemsOf(setup());
    expect(p).toEqual([{ fixId: "init:codex", label: "Codex" }]);
    expect(problemLine(p)).toBe("Codex needs a quick fix. Press f.");
    expect(problemLine([...p, { fixId: "init:grok", label: "Grok Build" }])).toBe(
      "Codex and Grok Build need a quick fix. Press f.",
    );
    expect(problemLine([...p, { fixId: "a", label: "A" }, { fixId: "b", label: "B" }])).toBe(
      "3 tools need a quick fix. Press f.",
    );
    expect(problemLine([])).toBe("");
    expect(problemsOf(undefined)).toEqual([]);
  });

  it("shows one line above the board", () => {
    const { frame } = mount({ state: { sessions: three(), setup: setup() } });
    const lines = frame().split("\n");
    const at = lines.findIndex((l) => l.includes("Codex needs a quick fix. Press f."));
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(lines.findIndex((l) => l.includes("Claude Code")));
  });

  it("shows nothing when all is well", () => {
    const ok = { ...setup(), health: [{ level: "ok" as const, text: "Up to date" }] };
    expect(mount({ state: { sessions: three(), setup: ok } }).frame()).not.toContain("quick fix");
  });

  it("runs the fix with working rows on f", async () => {
    let finish: () => void = () => undefined;
    const applyFix = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const m = mount({ state: { sessions: three(), setup: setup() }, actions: { applyFix } });
    await m.press("f", () => expect(m.frame()).toContain("Fixing things"));
    await vi.waitFor(() => expect(applyFix).toHaveBeenCalledWith("init:codex"));
    expect(m.frame()).toContain("Codex");
    finish();
    await vi.waitFor(() => expect(m.frame()).toContain("✓"));
    await vi.waitFor(() => expect(m.frame()).toContain("All fixed."));
    await m.press("\r", () => expect(m.frame()).toContain("◆ Claude Code"));
  });

  it("says why a fix failed", async () => {
    const applyFix = vi.fn(async () => {
      throw new Error("Its settings file is locked.");
    });
    const m = mount({ state: { sessions: three(), setup: setup() }, actions: { applyFix } });
    await m.press("f", () => expect(m.frame()).toContain("Fixing things"));
    await vi.waitFor(() => expect(m.frame()).toContain("Its settings file is locked."));
    expect(m.frame()).toContain("✗");
    expect(m.frame()).toContain("Some fixes failed.");
  });

  it("says all is in order when f has nothing to do", async () => {
    const m = mount({ state: { sessions: three() } });
    await m.press("f", () => expect(m.frame()).toContain("Everything is in order."));
  });
});

describe("home: uninstall", () => {
  async function toConfirm(over: Parameters<typeof mount>[0] = {}) {
    const m = mount({ state: { sessions: three() }, ...over });
    await m.press("/", () => expect(m.frame()).toContain("What would you like to do?"));
    await type(m, "unin");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Remove Conveno?"));
    return m;
  }

  it("asks in plain words, with Keep as the default", async () => {
    const stopService = vi.fn(async () => undefined);
    const m = await toConfirm({ deps: fakeDeps({ stopService }) });
    expect(m.frame().replace(/\s+/g, " ")).toContain(
      "Remove Conveno from all your AI tools? They keep working as before.",
    );
    expect(m.frame()).toContain("[ Keep Conveno ]");
    // The default does nothing and goes back.
    await m.press("\r", () => expect(m.frame()).toContain("◆ Claude Code"));
    expect(stopService).not.toHaveBeenCalled();
  });

  it("goes back on esc", async () => {
    const m = await toConfirm();
    await m.press(ESC, () => expect(m.frame()).toContain("◆ Claude Code"));
  });

  it("shows working rows, then leaves with a goodbye", async () => {
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const deps = fakeDeps({
      stopService: async () => {
        calls.push("stop");
      },
      removeSetup: () =>
        new Promise<void>((resolve) => {
          calls.push("remove");
          release = resolve;
        }),
    });
    const m = await toConfirm({ deps });
    m.r.stdin.write(RIGHT);
    await vi.waitFor(() => expect(m.frame()).toContain("[ Remove it ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Taking Conveno out of your AI tools"));
    await vi.waitFor(() => expect(calls).toEqual(["stop", "remove"]));
    // The first row's tick can render a moment after the second step starts.
    await vi.waitFor(() => expect(m.frame()).toContain("✓"));
    expect(m.frame()).toContain("Stopping Conveno");
    expect(m.onQuit).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(m.onQuit).toHaveBeenCalled(), { timeout: 3000 });
    expect(m.onQuit.mock.calls[0]?.[0]).toContain("Conveno is removed.");
    expect(m.frame()).toContain("Bye!");
  });

  it("says what went wrong and leaves with it", async () => {
    const deps = fakeDeps({
      removeSetup: async () => {
        throw new Error("Couldn't take Conveno out of Codex.");
      },
    });
    const m = await toConfirm({ deps });
    m.r.stdin.write(RIGHT);
    await vi.waitFor(() => expect(m.frame()).toContain("[ Remove it ]"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Couldn't take Conveno out of Codex."));
    expect(m.frame()).toContain("✗");
    await m.press("\r", () => expect(m.onQuit).toHaveBeenCalled());
    expect(m.onQuit.mock.calls[0]?.[0]).toContain("conveno uninstall");
  });
});
