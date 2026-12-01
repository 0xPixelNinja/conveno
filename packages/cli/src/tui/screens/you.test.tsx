import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Layout, ScreenProps } from "../contract.js";
import { makeUiTheme, ThemeProvider } from "../ui.js";
import You from "./you.js";

const wait = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const DOWN = "\u001B[B";
const ENTER = "\r";
const theme = makeUiTheme({}, { colourLevel: 0, unicode: true });
const iso = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();

const sessions = [
  { id: "s1", name: "claude-orch" },
  { id: "s2", name: "codex-fix" },
] as never;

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

function fakeState(over: Partial<AppState> = {}): AppState {
  return {
    connection: "ready",
    sessions,
    history: {},
    historyMore: {},
    unread: 1,
    inbox: [message as never],
    tickets: [question as never, permission as never],
    ...over,
  };
}

function setup(over: { state?: AppState; layout?: Layout; columns?: number } = {}) {
  const actions = {
    send: vi.fn(async () => undefined),
    answerTicket: vi.fn(async () => undefined),
    decide: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
  } as unknown as AppActions;
  const toast = vi.fn();
  const claimKeys = vi.fn();
  const props: ScreenProps = {
    state: over.state ?? fakeState(),
    actions,
    layout: over.layout ?? "normal",
    rows: 24,
    columns: over.columns ?? 100,
    active: true,
    setKeys: vi.fn(),
    setCommands: vi.fn(),
    go: vi.fn(),
    toast,
    setTyping: vi.fn(),
    claimKeys,
  };
  const r = render(
    <ThemeProvider theme={theme}>
      <You {...props} />
    </ThemeProvider>,
  );
  return { ...r, actions, toast, claimKeys };
}

describe("You", () => {
  it("shows questions, permission requests and messages", async () => {
    const { lastFrame } = setup();
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("NEEDS YOU · 2");
    expect(f).toContain("Question from claude-orch");
    expect(f).toContain("Ship the migration now?");
    expect(f).toContain("[1] ship now [2] wait for review");
    expect(f).toContain("or type your own");
    expect(f).toContain("Wants to run a command");
    expect(f).toContain("pnpm test --filter api");
    expect(f).toContain("denied by itself in 4:");
    expect(f).toContain("MESSAGES · 1");
    expect(f).toContain("opencode-ui  Header is done");
  });

  it("answers with a digit", async () => {
    const { stdin, actions, toast } = setup();
    await wait();
    stdin.write("2");
    await wait();
    expect(actions.answerTicket).toHaveBeenCalledWith("t1", "wait for review");
    expect(toast).toHaveBeenCalledWith("Sent");
  });

  it("allows and denies a permission request", async () => {
    const a = setup();
    await wait();
    a.stdin.write(DOWN);
    await wait();
    a.stdin.write("y");
    await wait();
    expect(a.actions.decide).toHaveBeenCalledWith("t2", true);
    expect(a.toast).toHaveBeenCalledWith("Allowed");
    const b = setup();
    await wait();
    b.stdin.write(DOWN);
    await wait();
    b.stdin.write("n");
    await wait();
    expect(b.actions.decide).toHaveBeenCalledWith("t2", false);
    expect(b.toast).toHaveBeenCalledWith("Denied");
  });

  it("types an answer with Enter", async () => {
    const { stdin, actions } = setup();
    await wait();
    stdin.write(ENTER);
    await wait();
    stdin.write("do it tomorrow");
    await wait();
    stdin.write(ENTER);
    await wait();
    expect(actions.answerTicket).toHaveBeenCalledWith("t1", "do it tomorrow");
  });

  it("replies to a message", async () => {
    const { stdin, actions, toast, lastFrame } = setup();
    await wait();
    stdin.write(DOWN);
    stdin.write(DOWN);
    await wait();
    stdin.write(ENTER);
    await wait();
    expect(lastFrame()).toContain("Reply to opencode-ui");
    stdin.write("thanks");
    await wait();
    stdin.write(ENTER);
    await wait();
    expect(actions.send).toHaveBeenCalledWith("opencode-ui", "thanks");
    expect(toast).toHaveBeenCalledWith("Sent");
  });

  it("shows the empty state", async () => {
    const { lastFrame } = setup({ state: fakeState({ tickets: [], inbox: [] }) });
    await wait();
    expect(lastFrame()).toContain("Nothing needs you right now.");
  });

  it("shows OPEN and DONE TODAY beside the list when wide", async () => {
    const done = {
      ...question,
      id: "t3",
      status: "answered",
      answer: "ok",
      answeredBy: "human",
      answeredAt: iso(1),
    };
    const { lastFrame } = setup({
      layout: "wide",
      columns: 130,
      state: fakeState({ tickets: [question as never, done as never] }),
    });
    await wait();
    const f = lastFrame() ?? "";
    expect(f).toContain("OPEN · 1");
    expect(f).toContain("DONE TODAY · 1");
    expect(f).toContain("Your answer goes straight back");
  });

  it("marks the shown messages as read", async () => {
    const { actions } = setup();
    await wait();
    expect(actions.markRead).toHaveBeenCalledWith([message.id]);
  });

  it("claims only the digits that answer an option", async () => {
    const { claimKeys } = setup();
    await wait();
    expect(claimKeys).toHaveBeenLastCalledWith(["1", "2"]);
  });
});
