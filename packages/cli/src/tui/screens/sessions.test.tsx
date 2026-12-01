import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Layout, ScreenProps } from "../contract.js";
import { makeUiTheme, ThemeProvider } from "../ui.js";
import Sessions, { listColumns } from "./sessions.js";

const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const DOWN = "\u001B[B";
const ENTER = "\r";
const ESC = "\u001B";
const theme = makeUiTheme({}, { colourLevel: 0, unicode: true });
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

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

function fakeState(over: Partial<AppState> = {}): AppState {
  return {
    connection: "ready",
    inbox: [],
    unread: 0,
    tickets: [],
    history: {},
    historyMore: {},
    sessions: [
      session({
        name: "claude-orch",
        isOrchestrator: true,
        status: "busy",
        statusText: "Reviewing the plan",
        auto: true,
      }),
      session({ name: "codex-fix", cli: "codex", unreadCount: 2 }),
      session({ name: "opencode-ui", cli: "opencode", status: "offline", lastSeenAt: iso(3) }),
      session({
        name: "laptop:grok-docs",
        cli: "grok",
        remote: true,
        deviceName: "Laptop",
        cwd: "/Users/me/docs",
      }),
    ],
    ...over,
  };
}

function fakeActions(): AppActions {
  const ok = vi.fn(async () => undefined);
  return {
    send: vi.fn(ok),
    setAuto: vi.fn(ok),
    stop: vi.fn(ok),
    loadHistory: vi.fn(ok),
    peek: vi.fn(async () => ({
      session: "x",
      mode: "recent",
      turns: [],
      truncated: false,
      redacted: true,
    })),
  } as unknown as AppActions;
}

function setup(over: { state?: AppState; layout?: Layout; columns?: number } = {}) {
  const actions = fakeActions();
  const go = vi.fn();
  const toast = vi.fn();
  const setTyping = vi.fn();
  const columns = over.columns ?? 100;
  const props: ScreenProps = {
    state: over.state ?? fakeState(),
    actions,
    layout: over.layout ?? "normal",
    rows: 20,
    columns,
    active: true,
    setKeys: vi.fn(),
    setCommands: vi.fn(),
    go,
    toast,
    setTyping,
    claimKeys: vi.fn(),
  };
  const r = render(
    <ThemeProvider theme={theme}>
      <Sessions {...props} />
    </ThemeProvider>,
  );
  return { ...r, actions, go, toast, setTyping };
}

describe("Sessions", () => {
  it("groups by machine and shows plain status words", async () => {
    const { lastFrame } = setup();
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("THIS PC · 3");
    expect(f).toContain("LAPTOP · 1");
    expect(f).toContain("synced");
    expect(f.indexOf("THIS PC")).toBeLessThan(f.indexOf("LAPTOP"));
    expect(f).toContain("working");
    expect(f).toContain("2 new");
    expect(f).toContain("offline 3m");
    expect(f).toContain("waiting");
    expect(f).toContain("~/api");
    expect(f).toContain("◆");
  });

  it("shows the empty state", async () => {
    const { lastFrame } = setup({ state: fakeState({ sessions: [] }) });
    await wait();
    expect(lastFrame()).toContain("No sessions yet.");
  });

  it("has a header row and keeps every column apart when narrow", async () => {
    const { lastFrame } = setup({ layout: "narrow", columns: 70 });
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("claude-orch");
    const head = f.split("\n").find((l) => l.includes("NAME")) ?? "";
    for (const w of ["NAME", "CLI", "FOLDER", "STATUS", "AUTO"]) expect(head).toContain(w);
    expect(f).toContain("~/api");
    // No line is wider than the screen, and two spaces always separate the columns.
    for (const line of f.split("\n")) expect([...line].length).toBeLessThanOrEqual(70);
    expect(f).toMatch(/claude-orch +\[cl\] {2}~\/api {2,}working/);
  });

  it("fits the offline status in its column and dims nothing into the next one", async () => {
    const { lastFrame } = setup({ layout: "normal", columns: 90 });
    await wait();
    expect(lastFrame()).toMatch(/\[oc\] {2}~\/api {2,}offline 3m/);
  });

  it("works out the columns from the width", () => {
    const wideList = listColumns(130, 26);
    expect(wideList.name).toBe(27);
    expect(wideList.folder).toBe(130 - 32 - 27);
    expect(listColumns(60, 40).name).toBeGreaterThanOrEqual(8);
    expect(listColumns(60, 40).folder).toBeGreaterThanOrEqual(10);
    expect(listColumns(100, 3).name).toBe(12);
    expect(listColumns(200, 80).name).toBe(32);
  });

  it("shows the side panel and loads history when wide", async () => {
    const state = fakeState();
    const { lastFrame, actions } = setup({ state, layout: "wide", columns: 130 });
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("LATEST");
    expect(f).toContain("RIGHT NOW");
    expect(f).toContain("Reviewing the plan");
    expect(f).toContain("lead");
    expect(actions.loadHistory).toHaveBeenCalledWith("claude-orch");
  });

  it("moves the selection and opens a session with Enter", async () => {
    const { lastFrame, stdin } = setup();
    await wait();
    stdin.write(DOWN);
    await wait();
    stdin.write(ENTER);
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("Sessions › codex-fix");
    expect(f).toContain("Chat");
    expect(f).toContain("Live view");
    stdin.write(ESC);
    await wait();
    expect(lastFrame()).toContain("THIS PC");
  });

  it("sends a message from the message box", async () => {
    const { stdin, actions, toast, setTyping } = setup();
    await wait();
    stdin.write("m");
    await wait();
    expect(setTyping).toHaveBeenLastCalledWith(true);
    stdin.write("hello there");
    await wait();
    stdin.write(ENTER);
    await wait();
    expect(actions.send).toHaveBeenCalledWith("claude-orch", "hello there");
    expect(toast).toHaveBeenCalledWith("Sent to claude-orch");
  });

  it("tells the owner a busy session gets the message after its step", async () => {
    const { stdin, lastFrame } = setup();
    await wait();
    stdin.write("m");
    await wait();
    stdin.write("hi");
    await wait();
    stdin.write(ENTER);
    await wait(80);
    expect(lastFrame()).toContain("It gets this when it finishes its current step.");
  });

  it("filters as you type and Esc clears it", async () => {
    const { stdin, lastFrame } = setup();
    await wait();
    stdin.write("o");
    await wait();
    stdin.write("pencode");
    await wait();
    let f = lastFrame() ?? "";
    expect(f).toContain("Filter opencode");
    expect(f).toContain("opencode-ui");
    expect(f).not.toContain("codex-fix");
    stdin.write(ESC);
    await wait();
    f = lastFrame() ?? "";
    expect(f).toContain("codex-fix");
  });

  it("f starts a filter for words that begin with a key letter", async () => {
    const { stdin, lastFrame } = setup();
    await wait();
    stdin.write("f");
    await wait();
    stdin.write("c");
    stdin.write("o");
    stdin.write("d");
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("codex-fix");
    expect(f).not.toContain("claude-orch");
  });

  it("turns auto on or off with a", async () => {
    const { stdin, actions } = setup();
    await wait();
    stdin.write("a");
    await wait();
    expect(actions.setAuto).toHaveBeenCalledWith("claude-orch", false);
  });

  it("asks before it stops a session", async () => {
    const { stdin, lastFrame, actions } = setup();
    await wait();
    stdin.write(DOWN);
    await wait();
    stdin.write("x");
    await wait();
    expect(lastFrame()).toContain("Stop codex-fix? y/n");
    stdin.write("n");
    await wait();
    expect(actions.stop).not.toHaveBeenCalled();
    stdin.write("x");
    await wait();
    stdin.write("y");
    await wait();
    expect(actions.stop).toHaveBeenCalledWith("codex-fix");
  });

  it("n goes to the New screen", async () => {
    const { stdin, go } = setup();
    await wait();
    stdin.write("n");
    await wait();
    expect(go).toHaveBeenCalledWith("new");
  });
});
