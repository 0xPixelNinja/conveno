/** Mouse behaviour of every screen, driven with SGR reports as a terminal sends them. */
import { render } from "ink-testing-library";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Layout, ScreenProps } from "../contract.js";
import { MouseHub, MouseParser } from "../mouse.js";
import { pressUntil } from "../test-helpers.js";
import { MouseProvider, makeUiTheme, ThemeProvider } from "../ui.js";
import DevicesScreen from "./devices.js";
import NewScreen from "./new.js";
import Sessions from "./sessions.js";
import SetupScreen from "./setup.js";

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
  /**
   * Wait until `text` is on screen and a target of `kind` is registered and laid out under it, and
   * return where it is. Ink registers a box in an effect after the frame is drawn, so a click sent
   * the moment the text appears can reach nothing. Nothing is sent here, so nothing is sent twice.
   */
  const at = async (text: string, nth = 0, dx = 0, kind: "click" | "wheel" = "click") =>
    vi.waitFor(
      () => {
        const p = pos(text, nth);
        expect(hub.hit(kind, p.col + dx, p.row), `no ${kind} target under "${text}"`).toBeDefined();
        return p;
      },
      { timeout: 4000, interval: 10 },
    );
  /** Click on the text itself, `dx` columns in. Check the effect with `vi.waitFor`. */
  const click = async (text: string, dx = 0, nth = 0) => {
    const p = await at(text, nth, dx);
    clickAt(p.col + dx, p.row);
  };
  const wheel = async (text: string, dir: "up" | "down", times = 1) => {
    const p = await at(text, 0, 0, "wheel");
    for (let i = 0; i < times; i++)
      send(`\x1b[<${dir === "up" ? 64 : 65};${p.col + 1};${p.row + 1}M`);
  };
  return {
    ...r,
    hub,
    send,
    frame,
    pos,
    at,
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
    session({ name: "claude-orch", isOrchestrator: true, status: "busy", spawned: true }),
    session({ name: "codex-fix", cli: "codex" }),
    session({ name: "opencode-ui", cli: "opencode" }),
  ];
  const mk = () => {
    const actions = {
      stop: vi.fn(async () => undefined),
      send: vi.fn(async () => undefined),
      rename: vi.fn(async () => undefined),
    };
    const { p } = screenProps(baseState({ sessions }), actions as never, { rows: 20 });
    return { actions, h: harness(<Sessions {...p} />) };
  };

  it("click selects a row, a second click opens the message box", async () => {
    const { h } = mk();
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*claude-orch/));
    await h.click("codex-fix");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*codex-fix/));
    await vi.waitFor(() => expect(h.frame()).not.toContain("Message codex-fix"));
    await h.click("codex-fix");
    await vi.waitFor(() => expect(h.frame()).toContain("Message codex-fix"));
    h.unmount();
  });

  it("double-click opens the message box at once", async () => {
    const { h } = mk();
    const p = await h.at("opencode-ui");
    h.clickAt(p.col, p.row);
    h.clickAt(p.col, p.row);
    await vi.waitFor(() => expect(h.frame()).toContain("Message opencode-ui"));
    h.unmount();
  });

  it("the wheel moves the selection and a group header does nothing", async () => {
    const { h } = mk();
    await h.wheel("codex-fix", "down");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*codex-fix/));
    await h.wheel("codex-fix", "up");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*claude-orch/));
    // A group header is not a click target, so this is a click on nothing.
    const header = await vi.waitFor(() => h.pos("THIS PC"));
    h.clickAt(header.col, header.row);
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*claude-orch/));
    await vi.waitFor(() => expect(h.frame()).not.toContain("Message claude-orch"));
    h.unmount();
  });

  it("the legend starts the filter", async () => {
    const { h } = mk();
    await h.click("type to filter");
    await vi.waitFor(() => expect(h.frame()).toContain("Esc clears"));
    h.unmount();
  });

  it("y answers the stop question", async () => {
    const { actions, h } = mk();
    await pressUntil(h.stdin, "x", () => expect(h.frame()).toContain("Stop claude-orch? y/n"));
    await h.click("y/n");
    await vi.waitFor(() => expect(actions.stop).toHaveBeenCalledWith("claude-orch"));
    await vi.waitFor(() => expect(h.frame()).not.toContain("Stop claude-orch?"));
    h.unmount();
  });

  it("n on the stop question cancels", async () => {
    const { actions, h } = mk();
    await pressUntil(h.stdin, "x", () => expect(h.frame()).toContain("Stop claude-orch? y/n"));
    await h.click("y/n", 2);
    await vi.waitFor(() => expect(h.frame()).not.toContain("Stop claude-orch?"));
    expect(actions.stop).not.toHaveBeenCalled();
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

  it("picks a CLI and ticks the window box", async () => {
    const { h } = mk();
    await h.click("OpenCode");
    await vi.waitFor(() => expect(h.frame()).toMatch(/◉ OpenCode/));
    await h.click("in a window");
    await vi.waitFor(() => expect(h.frame()).toContain("[x] in a window"));
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ WHERE/));
    h.unmount();
  });

  it("clicking a field focuses it", async () => {
    const { h } = mk();
    await h.click("Press Enter to").catch(() => undefined);
    await h.click("What should it start on?");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ TASK/));
    h.unmount();
  });

  it("⏎ Start and Esc cancel are buttons", async () => {
    const { spawn, calls, h } = mk();
    await h.click("Start");
    await vi.waitFor(() => expect(spawn).toHaveBeenCalled());
    await vi.waitFor(() => expect(calls.go.at(-1)).toEqual(["sessions", "s1"]));
    h.unmount();

    const second = mk();
    await second.h.click("Esc cancel");
    await vi.waitFor(() => expect(second.calls.go.at(-1)).toEqual(["sessions"]));
    await vi.waitFor(() => expect(second.spawn).not.toHaveBeenCalled());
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
    await h.click("laptop");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ laptop/));
    await h.click("r removes it");
    await vi.waitFor(() => expect(h.frame()).toContain("Remove laptop?"));
    await h.click("y/n");
    await vi.waitFor(() => expect(actions.revokeDevice).toHaveBeenCalledWith("d2"));
    h.unmount();
  });

  it("n says no, and the wheel moves the selection", async () => {
    const { actions, h } = mk();
    await h.wheel("laptop", "down");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ laptop/));
    await h.click("r removes it");
    await h.click("y/n", 2);
    await vi.waitFor(() => expect(h.frame()).not.toContain("Remove laptop?"));
    expect(actions.revokeDevice).not.toHaveBeenCalled();
    h.unmount();
  });

  it("p adds a machine starts pairing, and Esc stops is a button", async () => {
    const { actions, h } = mk();
    await h.click("p adds a machine");
    await vi.waitFor(() => expect(actions.pair).toHaveBeenCalled());
    await vi.waitFor(() => expect(h.frame()).toContain("conveno devices join"));
    await h.click("Esc stops");
    await vi.waitFor(() => expect(actions.cancelPair).toHaveBeenCalled());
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
      getExtras: vi.fn(async () => ({ helpers: true })),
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
    await h.click("[ ] ", 1);
    await vi.waitFor(() => expect(h.frame()).toMatch(/\[x\] .*Claude Code/));
    await h.click("OpenCode");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*OpenCode/));
    await h.click("Codex");
    await vi.waitFor(() => expect(h.frame()).toMatch(/▸ .*Codex/));
    await h.click("Codex");
    await vi.waitFor(() => expect(h.frame()).toContain("Apply? y/n"));
    // Claude is picked, so the picked row is what gets set up.
    await vi.waitFor(() => expect(actions.planFix).toHaveBeenCalledWith("init:claude"));
    h.unmount();
  });

  it("the fix target runs it, and the review answers with y or n", async () => {
    const { actions, h } = mk();
    await h.click("needs update");
    await vi.waitFor(() => expect(actions.planFix).toHaveBeenCalledWith("init:codex"));
    await h.click("y/n", 2);
    await vi.waitFor(() => expect(actions.applyFix).not.toHaveBeenCalled());
    await vi.waitFor(() => expect(h.frame()).toContain("YOUR CLIS"));
    await h.click("needs update");
    await h.click("y/n");
    await vi.waitFor(() => expect(actions.applyFix).toHaveBeenCalledWith("init:codex"));
    h.unmount();
  });

  it("the extras are checkboxes, and one turns the mouse off", async () => {
    const { actions, h } = mk();
    await vi.waitFor(() => expect(h.frame()).toContain("[x] Click and scroll with the mouse"));
    // The extras load after the first frame; a click before that would flip the default.
    await vi.waitFor(() => expect(h.frame()).toContain("[x] Get the Claude and Codex helpers"));
    await h.click("Get the Claude and Codex helpers");
    await vi.waitFor(() => expect(actions.setHelpers).toHaveBeenCalledWith(false));
    await h.click("Click and scroll with the mouse");
    await vi.waitFor(() => expect(h.hub.enabled).toBe(false));
    await vi.waitFor(() => expect(h.frame()).toContain("[ ] Click and scroll with the mouse"));
    h.unmount();
  });
});
