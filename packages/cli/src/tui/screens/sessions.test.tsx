import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Layout, ScreenProps } from "../contract.js";
import { pressUntil } from "../test-helpers.js";
import { makeUiTheme, ThemeProvider } from "../ui.js";
import Sessions, { listColumns } from "./sessions.js";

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
    sessions: [
      session({
        name: "claude-orch",
        isOrchestrator: true,
        status: "busy",
        statusText: "Reviewing the plan",
      }),
      session({ name: "codex-fix", cli: "codex", spawned: true }),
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
    setLead: vi.fn(ok),
    clearLead: vi.fn(ok),
    rename: vi.fn(ok),
    stop: vi.fn(ok),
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

const see = (f: () => string | undefined, text: string) => () => expect(f()).toContain(text);

describe("Sessions", () => {
  it("groups by machine and shows plain status words", async () => {
    const { lastFrame } = setup();
    await vi.waitFor(see(lastFrame, "THIS PC · 2"));
    const f = lastFrame() ?? "";
    expect(f).toContain("LAPTOP · 1");
    expect(f).toContain("synced");
    expect(f.indexOf("THIS PC")).toBeLessThan(f.indexOf("LAPTOP"));
    expect(f).toContain("working");
    expect(f).toContain("idle");
    expect(f).toContain("~/api");
    expect(f).toContain("◆");
  });

  it("shows online sessions only", async () => {
    const state = fakeState({
      sessions: [session({ name: "up" }), session({ name: "gone", status: "offline" })],
    });
    const { lastFrame } = setup({ state });
    await vi.waitFor(see(lastFrame, "up"));
    expect(lastFrame()).not.toContain("gone");
  });

  it("shows the empty state", async () => {
    const { lastFrame } = setup({ state: fakeState({ sessions: [] }) });
    await vi.waitFor(see(lastFrame, "Nothing is running yet."));
  });

  it("has a header row and keeps every column apart when narrow", async () => {
    const { lastFrame } = setup({ layout: "narrow", columns: 70 });
    await vi.waitFor(see(lastFrame, "claude-orch"));
    const f = lastFrame() ?? "";
    const head = f.split("\n").find((l) => l.includes("NAME")) ?? "";
    for (const w of ["NAME", "CLI", "FOLDER", "STATUS"]) expect(head).toContain(w);
    expect(f).toContain("~/api");
    // No line is wider than the screen, and two spaces always separate the columns.
    for (const line of f.split("\n")) expect([...line].length).toBeLessThanOrEqual(70);
    expect(f).toMatch(/claude-orch +\[cl\] {2}~\/api {2,}working/);
  });

  it("works out the columns from the width", () => {
    const wideList = listColumns(130, 26);
    expect(wideList.name).toBe(27);
    expect(wideList.folder).toBe(130 - 24 - 27);
    expect(listColumns(60, 40).name).toBeGreaterThanOrEqual(8);
    expect(listColumns(60, 40).folder).toBeGreaterThanOrEqual(10);
    expect(listColumns(100, 3).name).toBe(12);
    expect(listColumns(200, 80).name).toBe(32);
  });

  it("shows the side panel when wide", async () => {
    const { lastFrame } = setup({ layout: "wide", columns: 130 });
    await vi.waitFor(see(lastFrame, "RIGHT NOW"));
    const f = lastFrame() ?? "";
    expect(f).toContain("Reviewing the plan");
    expect(f).toContain("lead");
  });

  it("sends a message to the selected session", async () => {
    const { stdin, actions, toast, setTyping, lastFrame } = setup();
    await pressUntil(stdin, DOWN, () => expect(lastFrame()).toContain("▸ · codex-fix"));
    await pressUntil(stdin, "m", see(lastFrame, "Message codex-fix"));
    expect(setTyping).toHaveBeenLastCalledWith(true);
    stdin.write("hello there");
    await vi.waitFor(see(lastFrame, "hello there"));
    stdin.write(ENTER);
    await vi.waitFor(() => expect(actions.send).toHaveBeenCalledWith("codex-fix", "hello there"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("Sent to codex-fix"));
  });

  it("Enter starts a message, and Esc cancels it", async () => {
    const { stdin, lastFrame, actions } = setup();
    await pressUntil(stdin, ENTER, see(lastFrame, "Message claude-orch"));
    await pressUntil(stdin, ESC, () => expect(lastFrame()).not.toContain("Message claude-orch"));
    expect(actions.send).not.toHaveBeenCalled();
  });

  it("tells the owner a busy session gets the message after its step", async () => {
    const { stdin, toast, lastFrame } = setup();
    await pressUntil(stdin, "m", see(lastFrame, "Message claude-orch"));
    stdin.write("hi");
    await vi.waitFor(see(lastFrame, "hi"));
    stdin.write(ENTER);
    await vi.waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        "Sent to claude-orch. It gets this when it finishes its step.",
      ),
    );
  });

  it("makes a session the lead, and clears the lead from the lead", async () => {
    const { stdin, actions, lastFrame } = setup();
    await pressUntil(stdin, DOWN, () => expect(lastFrame()).toContain("▸ · codex-fix"));
    stdin.write("l");
    await vi.waitFor(() => expect(actions.setLead).toHaveBeenCalledWith("codex-fix"));
    const up = "\u001B[A";
    await pressUntil(stdin, up, () => expect(lastFrame()).toContain("▸ ◆ claude-orch"));
    stdin.write("l");
    await vi.waitFor(() => expect(actions.clearLead).toHaveBeenCalled());
  });

  it("renames a session", async () => {
    const { stdin, actions, lastFrame } = setup();
    await pressUntil(stdin, "r", see(lastFrame, "Rename claude-orch to"));
    // The box starts with the current name. Clear it, then type the new one.
    stdin.write("\u0015");
    await vi.waitFor(() => expect(lastFrame()).not.toContain("claude-orch claude-orch"));
    stdin.write("planner");
    await vi.waitFor(see(lastFrame, "planner"));
    stdin.write(ENTER);
    await vi.waitFor(() => expect(actions.rename).toHaveBeenCalledWith("claude-orch", "planner"));
  });

  it("filters as you type and Esc clears it", async () => {
    const { stdin, lastFrame } = setup();
    await pressUntil(stdin, "c", see(lastFrame, "Filter c"));
    stdin.write("odex");
    await vi.waitFor(see(lastFrame, "Filter codex"));
    const f = lastFrame() ?? "";
    expect(f).toContain("codex-fix");
    expect(f).not.toContain("claude-orch");
    stdin.write(ESC);
    await vi.waitFor(see(lastFrame, "claude-orch"));
  });

  it("f starts a filter for words that begin with a key letter", async () => {
    const { stdin, lastFrame } = setup();
    await pressUntil(stdin, "f", see(lastFrame, "Filter"));
    stdin.write("cod");
    await vi.waitFor(see(lastFrame, "Filter cod"));
    expect(lastFrame()).not.toContain("claude-orch");
  });

  it("asks before it stops a session Conveno started", async () => {
    const { stdin, lastFrame, actions } = setup();
    await pressUntil(stdin, DOWN, () => expect(lastFrame()).toContain("▸ · codex-fix"));
    await pressUntil(stdin, "x", see(lastFrame, "Stop codex-fix? y/n"));
    await pressUntil(stdin, "n", () => expect(lastFrame()).not.toContain("Stop codex-fix?"));
    expect(actions.stop).not.toHaveBeenCalled();
    await pressUntil(stdin, "x", see(lastFrame, "Stop codex-fix? y/n"));
    stdin.write("y");
    await vi.waitFor(() => expect(actions.stop).toHaveBeenCalledWith("codex-fix"));
  });

  it("does not offer to stop a session Conveno did not start", async () => {
    const { stdin, toast, actions } = setup();
    await vi.waitFor(() => {
      stdin.write("x");
      expect(toast).toHaveBeenCalled();
    });
    expect(toast.mock.calls[0]?.[0]).toMatch(/didn't start/);
    expect(actions.stop).not.toHaveBeenCalled();
  });

  it("n goes to the New screen", async () => {
    const { stdin, go } = setup();
    await vi.waitFor(() => {
      stdin.write("n");
      expect(go).toHaveBeenCalledWith("new");
    });
  });
});
