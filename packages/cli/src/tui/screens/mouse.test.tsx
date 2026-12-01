/** Mouse behaviour of every screen, driven with SGR reports as a terminal sends them. */
import { render } from "ink-testing-library";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Layout, ScreenProps } from "../contract.js";
import { MouseHub, MouseParser } from "../mouse.js";
import { MouseProvider, makeUiTheme, ThemeProvider } from "../ui.js";
import DevicesScreen from "./devices.js";
import NewScreen from "./new.js";
import { SessionView } from "./session-view.js";
import Sessions from "./sessions.js";
import SetupScreen from "./setup.js";
import You from "./you.js";

const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const theme = makeUiTheme({}, { colourLevel: 0, unicode: true });
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

/** Render under a mouse hub. `send` takes raw SGR text, the way it comes from the terminal. */
function harness(node: ReactElement, hub = new MouseHub()) {
  const wrap = (n: ReactElement) => (
    <ThemeProvider theme={theme}>
      <MouseProvider value={hub}>{n}</MouseProvider>
    </ThemeProvider>
  );
  const r = render(wrap(node));
  const parser = new MouseParser();
  const send = (seq: string) => {
    for (const e of parser.push(seq).events) hub.dispatch(e);
  };
  const frame = () => r.lastFrame() ?? "";
  /** Zero-based column and row of the `nth` place `text` shows on screen. */
  const pos = (text: string, nth = 0) => {
    let seen = 0;
    const lines = frame().split("\n");
    for (let row = 0; row < lines.length; row++) {
      let from = 0;
      for (;;) {
        const col = (lines[row] ?? "").indexOf(text, from);
        if (col < 0) break;
        if (seen === nth) return { col, row };
        seen++;
        from = col + 1;
      }
    }
    throw new Error(`"${text}" is not on screen:\n${frame()}`);
  };
  const clickAt = (col: number, row: number) => {
    send(`\x1b[<0;${col + 1};${row + 1}M`);
    send(`\x1b[<0;${col + 1};${row + 1}m`);
  };
  /** Click on the text itself, `dx` columns in. */
  const click = async (text: string, dx = 0, nth = 0) => {
    const p = pos(text, nth);
    clickAt(p.col + dx, p.row);
    await wait();
  };
  const wheel = async (text: string, dir: "up" | "down", times = 1) => {
    const p = pos(text);
    for (let i = 0; i < times; i++)
      send(`\x1b[<${dir === "up" ? 64 : 65};${p.col + 1};${p.row + 1}M`);
    await wait();
  };
  return {
    ...r,
    hub,
    send,
    frame,
    pos,
    click,
    clickAt,
    wheel,
    rerender: (n: ReactElement) => r.rerender(wrap(n)),
  };
}

function session(over: Record<string, unknown>) {
  return {
    id: String(over.name),
    name: "x",
    cli: "claude",
    deviceId: "d1",
    cwd: "/home/me/api",
    status: "idle",
    isOrchestrator: false,
    deliveryTier: "next_turn",
    spawned: false,
    spawnDepth: 0,
    startedAt: iso(41),
    lastSeenAt: iso(1),
    ...over,
  } as never;
}

function baseState(over: Partial<AppState> = {}): AppState {
  return {
    connection: "ready",
    sessions: [],
    inbox: [],
    unread: 0,
    tickets: [],
    history: {},
    historyMore: {},
    ...over,
  };
}

function screenProps(
  state: AppState,
  actions: Partial<AppActions> = {},
  over: Partial<ScreenProps> = {},
) {
  const calls = { toast: [] as string[], go: [] as unknown[][] };
  const p: ScreenProps = {
    state,
    actions: actions as AppActions,
    layout: "normal" as Layout,
    rows: 24,
    columns: 100,
    active: true,
    setKeys: vi.fn(),
    setCommands: vi.fn(),
    go: (...a) => calls.go.push(a),
    toast: (t) => calls.toast.push(t),
    setTyping: vi.fn(),
    claimKeys: vi.fn(),
    ...over,
  };
  return { p, calls };
}

/* ---------- Sessions ---------- */

describe("Sessions with the mouse", () => {
  const sessions = [
    session({ name: "claude-orch", isOrchestrator: true, status: "busy" }),
    session({ name: "codex-fix", cli: "codex" }),
    session({ name: "opencode-ui", cli: "opencode" }),
  ];
  const mk = () => {
    const actions = {
      stop: vi.fn(async () => undefined),
      setAuto: vi.fn(async () => undefined),
      send: vi.fn(async () => undefined),
      loadHistory: vi.fn(async () => undefined),
      loadOlder: vi.fn(async () => false),
      peek: vi.fn(async () => ({ session: "x", mode: "recent", turns: [], truncated: false })),
    };
    const { p } = screenProps(baseState({ sessions }), actions as never, { rows: 20 });
    return { actions, h: harness(<Sessions {...p} />) };
  };

  it("click selects a row, a second click opens it", async () => {
    const { actions, h } = mk();
    await wait();
    expect(h.frame()).toMatch(/▸ .*claude-orch/);
    await h.click("codex-fix");
    expect(h.frame()).toMatch(/▸ .*codex-fix/);
    expect(h.frame()).not.toContain("Sessions ›");
    await h.click("codex-fix");
    expect(h.frame()).toContain("Sessions › codex-fix");
    expect(actions.loadHistory).toHaveBeenCalledWith("codex-fix");
    h.unmount();
  });

  it("double-click opens a row at once", async () => {
    const { h } = mk();
    await wait();
    const p = h.pos("opencode-ui");
    h.clickAt(p.col, p.row);
    h.clickAt(p.col, p.row);
    await wait();
    expect(h.frame()).toContain("Sessions › opencode-ui");
    h.unmount();
  });

  it("the wheel moves the selection and a group header does nothing", async () => {
    const { h } = mk();
    await wait();
    await h.wheel("codex-fix", "down");
    expect(h.frame()).toMatch(/▸ .*codex-fix/);
    await h.wheel("codex-fix", "up");
    expect(h.frame()).toMatch(/▸ .*claude-orch/);
    await h.click("THIS PC");
    expect(h.frame()).toMatch(/▸ .*claude-orch/);
    expect(h.frame()).not.toContain("Sessions ›");
    h.unmount();
  });

  it("the legend starts the filter, and y/n answer the stop question", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("type to filter");
    expect(h.frame()).toContain("Esc clears");
    h.unmount();

    const second = mk();
    await wait();
    second.h.send("\x1b[<0;1;1M"); // empty cell, nothing happens
    second.h.send("\x1b[<0;1;1m");
    second.h.hub.press("x");
    // Keys come from stdin in the app; here the stop question is opened with x on stdin.
    second.h.stdin.write("x");
    await wait();
    expect(second.h.frame()).toContain("Stop claude-orch? y/n");
    await second.h.click("y/n");
    expect(second.actions.stop).toHaveBeenCalledWith("claude-orch");
    expect(second.h.frame()).not.toContain("Stop claude-orch?");
    expect(actions.stop).not.toHaveBeenCalled();
    second.h.unmount();
  });

  it("n on the stop question cancels", async () => {
    const { actions, h } = mk();
    await wait();
    h.stdin.write("x");
    await wait();
    await h.click("y/n", 2);
    expect(actions.stop).not.toHaveBeenCalled();
    expect(h.frame()).not.toContain("Stop claude-orch?");
    h.unmount();
  });
});

/* ---------- Session view: tabs, chat, scrollback ---------- */

describe("Session view with the mouse", () => {
  const msg = (n: number, over: Record<string, unknown> = {}) => ({
    id: `m${String(n).padStart(3, "0")}`,
    kind: "text",
    from: "w1",
    fromName: "worker",
    to: "you",
    urgent: false,
    createdAt: new Date(Date.UTC(2026, 10, 27, 12, 0, n)).toISOString(),
    body: { text: `message ${n}` },
    ...over,
  });
  const many = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => msg(from + i)) as never[];
  const s = session({ id: "w1", name: "worker" }) as never;

  function view(history: never[], more: boolean, actions: Partial<AppActions> = {}) {
    const state = baseState({ sessions: [s], history: { w1: history }, historyMore: { w1: more } });
    const acts = {
      loadHistory: vi.fn(async () => undefined),
      loadOlder: vi.fn(async () => false),
      send: vi.fn(async () => undefined),
      peek: vi.fn(async () => ({ session: "w1", mode: "recent", turns: [], truncated: false })),
      ...actions,
    } as unknown as AppActions;
    const el = (st: AppState) => (
      <SessionView
        session={s}
        state={st}
        actions={acts}
        layout="normal"
        rows={20}
        columns={100}
        active
        focusBox={false}
        setTyping={vi.fn()}
        toast={vi.fn()}
        onClose={vi.fn()}
      />
    );
    return { acts, state, el };
  }

  it("loads history on open and shows the newest messages", async () => {
    const v = view(many(1, 60), true);
    const h = harness(v.el(v.state));
    await wait();
    expect(v.acts.loadHistory).toHaveBeenCalledWith("w1");
    expect(h.frame()).toContain("message 60");
    expect(h.frame()).not.toContain("message 1\n");
    h.unmount();
  });

  it("tabs are clickable", async () => {
    const v = view(many(1, 3), false);
    const h = harness(v.el(v.state));
    await wait();
    await h.click("Info");
    expect(h.frame()).toContain("Wakes up");
    await h.click("Live view");
    expect(h.frame()).toContain("LIVE VIEW");
    await h.click("Chat");
    expect(h.frame()).toContain("message 3");
    h.unmount();
  });

  it("the wheel scrolls back, and reaching the top loads older messages once", async () => {
    const v = view(many(1, 60), true);
    const h = harness(v.el(v.state));
    await wait();
    await h.wheel("message 60", "up", 3);
    expect(h.frame()).not.toContain("message 60");
    expect(v.acts.loadOlder).not.toHaveBeenCalled();
    await h.wheel("message 5", "up", 60);
    expect(h.frame()).toContain("Scroll up for older messages");
    expect(v.acts.loadOlder).toHaveBeenCalledWith("w1");
    expect(v.acts.loadOlder).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it("does not ask for older messages when there are none", async () => {
    const v = view(many(1, 60), false);
    const h = harness(v.el(v.state));
    await wait();
    await h.wheel("message 60", "up", 60);
    expect(h.frame()).toContain("message 1");
    expect(v.acts.loadOlder).not.toHaveBeenCalled();
    h.unmount();
  });

  it("PgUp, Home and End scroll the chat", async () => {
    const v = view(many(1, 60), true);
    const h = harness(v.el(v.state));
    await wait();
    h.stdin.write("\x1b[5~");
    await wait();
    expect(h.frame()).not.toContain("message 60");
    h.stdin.write("\x1b[F");
    await wait();
    expect(h.frame()).toContain("message 60");
    h.stdin.write("\x1b[H");
    await wait();
    expect(v.acts.loadOlder).toHaveBeenCalledWith("w1");
    h.unmount();
  });

  it("shows ↓ N new when you are scrolled up, and a click jumps to the newest", async () => {
    const v = view(many(1, 30), false);
    const h = harness(v.el(v.state));
    await wait();
    await h.wheel("message 30", "up", 3);
    const more = { ...v.state, history: { w1: many(1, 32) } };
    h.rerender(v.el(more));
    await wait();
    expect(h.frame()).toContain("↓ 2 new");
    expect(h.frame()).not.toContain("message 32");
    await h.click("↓ 2 new");
    expect(h.frame()).toContain("message 32");
    expect(h.frame()).not.toContain("↓");
    h.unmount();
  });

  it("End also jumps to the newest, and at the bottom new messages just follow", async () => {
    const v = view(many(1, 30), false);
    const h = harness(v.el(v.state));
    await wait();
    h.rerender(v.el({ ...v.state, history: { w1: many(1, 31) } }));
    await wait();
    expect(h.frame()).toContain("message 31");
    expect(h.frame()).not.toContain("new");
    await h.wheel("message 31", "up", 3);
    h.rerender(v.el({ ...v.state, history: { w1: many(1, 32) } }));
    await wait();
    expect(h.frame()).toContain("↓ 1 new");
    h.stdin.write("\x1b[F");
    await wait();
    expect(h.frame()).toContain("message 32");
    h.unmount();
  });

  it("older messages that arrive keep the same line on screen", async () => {
    const v = view(many(31, 60), true);
    const h = harness(v.el(v.state));
    await wait();
    await h.wheel("message 60", "up", 60);
    const before = h.frame();
    expect(before).toContain("message 31");
    h.rerender(v.el({ ...v.state, history: { w1: many(1, 60) }, historyMore: { w1: false } }));
    await wait();
    // Still reading message 31, not thrown to the start of the new page.
    expect(h.frame()).toContain("message 31");
    h.unmount();
  });

  it("a click on the message box focuses it", async () => {
    const v = view(many(1, 3), false);
    const h = harness(v.el(v.state));
    await wait();
    expect(h.frame()).toContain("Press Enter to message worker");
    await h.click("Press Enter to message worker");
    expect(h.frame()).toContain("Message worker…");
    h.unmount();
  });

  it("long messages wrap in the chat", async () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const v = view([msg(1, { body: { text: `${words} THE-END` } })] as never[], false);
    const h = harness(v.el(v.state));
    await wait();
    expect(h.frame()).toContain("word0 word1");
    expect(h.frame()).toContain("THE-END");
    for (const line of h.frame().split("\n")) expect([...line].length).toBeLessThanOrEqual(100);
    h.unmount();
  });
});

/* ---------- You ---------- */

describe("You with the mouse", () => {
  const question = {
    id: "t1",
    fromSession: "s1",
    toSession: "owner",
    kind: "question",
    question: "Ship the migration now?",
    options: ["ship now", "wait for review"],
    status: "open",
    createdAt: iso(5),
  };
  const permission = {
    id: "t2",
    fromSession: "s2",
    toSession: "owner",
    kind: "permission",
    question: "pnpm test --filter api",
    status: "open",
    createdAt: iso(4),
    expiresAt: new Date(Date.now() + 290_000).toISOString(),
  };
  const message = {
    id: "m1",
    kind: "text",
    from: "s2",
    fromName: "opencode-ui",
    to: "you",
    body: { text: "Header is done, take a look" },
    createdAt: iso(10),
  };
  const mk = (layout: Layout = "normal", columns = 100) => {
    const actions = {
      send: vi.fn(async () => undefined),
      answerTicket: vi.fn(async () => undefined),
      decide: vi.fn(async () => undefined),
      markRead: vi.fn(async () => undefined),
    };
    const state = baseState({
      sessions: [
        { id: "s1", name: "claude-orch" },
        { id: "s2", name: "codex-fix" },
      ] as never,
      unread: 1,
      inbox: [message as never],
      tickets: [question as never, permission as never],
    });
    const { p } = screenProps(state, actions as never, { layout, columns, rows: 24 });
    return { actions, h: harness(<You {...p} />) };
  };

  it("click selects a card", async () => {
    const { h } = mk();
    await wait();
    expect(h.frame()).toMatch(/▸ \? Question/);
    await h.click("Wants to run a command");
    expect(h.frame()).toMatch(/▸ ⚑ Wants to run/);
    h.unmount();
  });

  it("clicking an option answers the question", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("[2] wait for review");
    expect(actions.answerTicket).toHaveBeenCalledWith("t1", "wait for review");
    h.unmount();
  });

  it("clicking allow once or deny decides", async () => {
    const a = mk();
    await wait();
    await a.h.click("y allow once");
    expect(a.actions.decide).toHaveBeenCalledWith("t2", true);
    a.h.unmount();
    const b = mk();
    await wait();
    await b.h.click("n deny");
    expect(b.actions.decide).toHaveBeenCalledWith("t2", false);
    b.h.unmount();
  });

  it("clicking a message opens the reply box, and the wheel moves the selection", async () => {
    const { actions, h } = mk();
    await wait();
    await h.wheel("Ship the migration now?", "down");
    expect(h.frame()).toMatch(/▸ ⚑ Wants to run/);
    await h.click("Header is done");
    expect(h.frame()).toContain("Reply to opencode-ui…");
    h.stdin.write("on it");
    await wait();
    h.stdin.write("\r");
    await wait(60);
    expect(actions.send).toHaveBeenCalledWith("opencode-ui", "on it");
    h.unmount();
  });

  it("the side list on a wide terminal selects", async () => {
    const { h } = mk("wide", 100);
    await wait();
    expect(h.frame()).toMatch(/▸ \? Question/);
    await h.click("codex-fix  pnpm test");
    expect(h.frame()).toMatch(/▸ ⚑ Wants to run/);
    h.unmount();
  });
});

/* ---------- New ---------- */

describe("New with the mouse", () => {
  const setupData = {
    clis: [
      { cli: "claude", label: "Claude Code", status: "ready" as const },
      { cli: "opencode", label: "OpenCode", status: "ready" as const },
    ],
    health: [],
  };
  const mk = () => {
    const spawn = vi.fn(async () => ({ sessionId: "s1" }));
    const { p, calls } = screenProps(baseState({ setup: setupData }), { spawn } as never, {
      rows: 40,
    });
    return { spawn, calls, h: harness(<NewScreen {...p} />) };
  };

  it("picks a CLI, a way to run, and the auto box", async () => {
    const { h } = mk();
    await wait();
    await h.click("OpenCode");
    expect(h.frame()).toMatch(/◉ OpenCode/);
    await h.click("One task");
    expect(h.frame()).toMatch(/◉ One task/);
    expect(h.frame()).toMatch(/▸ HOW IT RUNS/);
    await h.click("reply on its own");
    expect(h.frame()).toContain("[x] reply on its own");
    h.unmount();
  });

  it("clicking a field focuses it", async () => {
    const { h } = mk();
    await wait();
    await h.click("Press Enter to").catch(() => undefined);
    await h.click("What should it start on?");
    expect(h.frame()).toMatch(/▸ TASK/);
    h.unmount();
  });

  it("⏎ Start and Esc cancel are buttons", async () => {
    const { spawn, calls, h } = mk();
    await wait();
    await h.click("Start");
    await wait(60);
    expect(spawn).toHaveBeenCalled();
    expect(calls.go.at(-1)).toEqual(["sessions", "s1"]);
    h.unmount();

    const second = mk();
    await wait();
    await second.h.click("Esc cancel");
    expect(second.calls.go.at(-1)).toEqual(["sessions"]);
    expect(second.spawn).not.toHaveBeenCalled();
    second.h.unmount();
  });
});

/* ---------- Devices ---------- */

describe("Devices with the mouse", () => {
  const devices = {
    devices: [
      {
        deviceId: "d2",
        name: "laptop",
        fingerprint: "f",
        self: false,
        online: false,
        sessions: 2,
        addedAt: "2026-11-01T00:00:00Z",
      },
      { deviceId: "d1", name: "desktop", fingerprint: "g", self: true, online: true, sessions: 0 },
    ],
    revoked: [],
  } as never;
  const relay = {
    state: "connected",
    relayUrl: "x",
    device: { deviceId: "d1", name: "desktop", fingerprint: "g" },
    peers: [],
  } as never;
  const mk = () => {
    const actions = {
      revokeDevice: vi.fn(async () => undefined),
      pair: vi.fn(() => new Promise<never>(() => undefined)),
      cancelPair: vi.fn(async () => undefined),
      openAccountPage: vi.fn(async () => undefined),
    };
    const { p, calls } = screenProps(
      baseState({ devices, relay, account: { signedIn: true, plan: "pro" } }),
      actions as never,
      { rows: 30 },
    );
    return { actions, calls, h: harness(<DevicesScreen {...p} />) };
  };

  it("click a machine, then remove it with the clickable question", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("laptop");
    expect(h.frame()).toMatch(/▸ laptop/);
    await h.click("r removes it");
    expect(h.frame()).toContain("Remove laptop?");
    await h.click("y/n");
    await wait(60);
    expect(actions.revokeDevice).toHaveBeenCalledWith("d2");
    h.unmount();
  });

  it("n says no, and the wheel moves the selection", async () => {
    const { actions, h } = mk();
    await wait();
    await h.wheel("laptop", "down");
    expect(h.frame()).toMatch(/▸ laptop/);
    await h.click("r removes it");
    await h.click("y/n", 2);
    expect(actions.revokeDevice).not.toHaveBeenCalled();
    expect(h.frame()).not.toContain("Remove laptop?");
    h.unmount();
  });

  it("p adds a machine starts pairing, and Esc stops is a button", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("p adds a machine");
    await wait();
    expect(actions.pair).toHaveBeenCalled();
    expect(h.frame()).toContain("conveno devices join");
    await h.click("Esc stops");
    await wait();
    expect(actions.cancelPair).toHaveBeenCalled();
    h.unmount();
  });
});

/* ---------- Setup ---------- */

describe("Setup with the mouse", () => {
  const data = {
    clis: [
      { cli: "claude", label: "Claude Code", version: "2.1.0", status: "ready" as const },
      { cli: "codex", label: "Codex", status: "needs-update" as const, note: "press ⏎ to fix" },
      { cli: "opencode", label: "OpenCode", status: "ready" as const },
    ],
    health: [],
  };
  const mk = () => {
    const actions = {
      refreshSetup: vi.fn(async () => undefined),
      applyFix: vi.fn(async () => undefined),
      getExtras: vi.fn(async () => ({ helpers: true, askBeforeRisky: false })),
      setHelpers: vi.fn(async () => undefined),
      planFix: vi.fn(async (id: string) => ({
        files: [
          {
            path: "~/.codex/config.toml",
            isNew: false,
            deleted: false,
            summary: id,
            lines: ["+x"],
          },
        ],
      })),
    };
    const { p, calls } = screenProps(baseState({ setup: data }), actions as never, { rows: 30 });
    return { actions, calls, h: harness(<SetupScreen {...p} />) };
  };

  it("the checkbox picks, a row selects, the selected row runs", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("[ ] ", 1);
    expect(h.frame()).toMatch(/\[x\] .*Claude Code/);
    await h.click("OpenCode");
    expect(h.frame()).toMatch(/▸ .*OpenCode/);
    await h.click("Codex");
    await h.click("Codex");
    await wait(60);
    expect(h.frame()).toContain("Apply? y/n");
    // Claude is picked, so the picked row is what gets set up.
    expect(actions.planFix).toHaveBeenCalledWith("init:claude");
    h.unmount();
  });

  it("the fix target runs it, and the review answers with y or n", async () => {
    const { actions, h } = mk();
    await wait();
    await h.click("needs update");
    await wait(60);
    expect(actions.planFix).toHaveBeenCalledWith("init:codex");
    await h.click("y/n", 2);
    await wait();
    expect(actions.applyFix).not.toHaveBeenCalled();
    expect(h.frame()).toContain("YOUR CLIS");
    await h.click("needs update");
    await wait(60);
    await h.click("y/n");
    await wait(60);
    expect(actions.applyFix).toHaveBeenCalledWith("init:codex");
    h.unmount();
  });

  it("the extras are checkboxes, and one turns the mouse off", async () => {
    const { actions, h } = mk();
    await wait();
    expect(h.frame()).toContain("[x] Click and scroll with the mouse");
    await h.click("Get the Claude and Codex helpers");
    await wait(60);
    expect(actions.setHelpers).toHaveBeenCalledWith(false);
    await h.click("Click and scroll with the mouse");
    expect(h.hub.enabled).toBe(false);
    expect(h.frame()).toContain("[ ] Click and scroll with the mouse");
    h.unmount();
  });
});
