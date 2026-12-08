import { stripVTControlCharacters } from "node:util";
import type { Session } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit, renderAt } from "../kit/harness.js";
import { DialogProvider, useDialog } from "../kit/index.js";
import { answerErrorText, needLine, needsText, sortedOptions, wakeStopText } from "../needs.js";
import { pressUntil } from "../test-helpers.js";
import { WorkerAccessScreen } from "./access.js";
import { fakeSession, fakeStore, sid } from "./fixtures.js";
import { Home } from "./Home.js";
import { stateText } from "./util.js";

const DOWN = "\x1b[B";
const ESC = "\x1b";
const SINCE = "2026-11-27T14:05:00.000Z";

type Need = NonNullable<Session["needsYou"]>[number];

const permission: Need = {
  id: "n1",
  kind: "permission",
  text: "npm test",
  tool: "Bash",
  options: [
    { id: "no", label: "No, stop", effect: "deny" },
    { id: "once", label: "Yes, once", effect: "allow_once" },
    { id: "always", label: "Yes, always", effect: "allow_always" },
  ],
  allowText: false,
  answerable: "here",
  since: SINCE,
};
const question: Need = {
  id: "n2",
  kind: "question",
  text: "Which database should it use?",
  options: [{ id: "pg", label: "Postgres", effect: "other" }],
  allowText: true,
  answerable: "here",
  since: SINCE,
};
const inWindow: Need = { ...permission, id: "n3", answerable: "in-window", options: [] };

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

/** The lead on top, then one helper that has `over`. The helper is the second row. */
function mount(over: Partial<Session>, actions: Partial<AppActions> = {}, columns = 100) {
  const state: Partial<AppState> = {
    sessions: [
      fakeSession(1, { name: "main", isOrchestrator: true, status: "busy" }),
      fakeSession(2, { cli: "codex", name: "api-fix", status: "waiting_on_question", ...over }),
    ],
  };
  const store = fakeStore(state, actions);
  const r = renderAt(
    <Kit colour={false}>
      <DialogProvider>
        <Home store={store} deps={{} as never} onSetup={() => undefined} onQuit={() => undefined} />
      </DialogProvider>
    </Kit>,
    columns,
    30,
  );
  mounted.push(r);
  const frame = (): string => stripVTControlCharacters(r.lastFrame() ?? "");
  return { r, frame, store };
}

describe("needs you rows", () => {
  it("says what it asks, with the tool", async () => {
    const m = mount({ needsYou: [permission] });
    await vi.waitFor(() => expect(m.frame()).toContain("needs you · Bash: npm test"));
    expect(m.frame()).toContain("1 need you");
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toContain("y answer"));
  });

  it("does not say waking up for messages that wake no one", () => {
    const base = { status: "idle" as const, wakeable: true };
    expect(stateText({ ...base, unreadCount: 1, unreadQuiet: 1 })).toBe("idle · 1 unread");
    expect(stateText({ ...base, unreadCount: 2, unreadQuiet: 1 })).toBe("waking up · 2 unread");
  });

  it("counts the others", () => {
    expect(needsText([permission, question, inWindow])).toBe(
      "needs you (+2 more) · Bash: npm test",
    );
  });

  it("says plainly when waking stopped", () => {
    const base = { status: "idle" as const };
    expect(stateText({ ...base, wakeStopped: { reason: "chain", since: SINCE } })).toBe(
      "Stopped waking itself. Type in its window to go on.",
    );
    expect(stateText({ ...base, wakeStopped: { reason: "hourly", since: SINCE } })).toBe(
      wakeStopText("hourly"),
    );
    // A background helper has no window: the person's message is how it goes on.
    expect(
      stateText({ ...base, deliveryTier: "acp", wakeStopped: { reason: "chain", since: SINCE } }),
    ).toBe("Stopped waking itself. Send it a message to go on.");
    expect(wakeStopText("hourly")).toContain("hourly limit");
  });

  it("keeps the tool out twice", () => {
    expect(needLine({ tool: "Edit", text: "Edit src/a.ts" })).toBe("Edit src/a.ts");
  });
});

describe("the answer dialog", () => {
  it("lists allow first and deny last, and sends the pick", async () => {
    const answerNeed = vi.fn(async () => undefined);
    const m = mount({ needsYou: [permission] }, { answerNeed });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks permission"));
    const f = m.frame();
    expect(f).toContain("Codex (api-fix)");
    expect(f).toContain("Bash");
    expect(f.indexOf("Yes, once")).toBeLessThan(f.indexOf("Yes, always"));
    expect(f.indexOf("Yes, always")).toBeLessThan(f.indexOf("No, stop"));
    m.r.stdin.write("\r");
    await vi.waitFor(() =>
      expect(answerNeed).toHaveBeenCalledWith(sid(2), "n1", { optionId: "once" }),
    );
    await vi.waitFor(() => expect(m.frame()).not.toContain("asks permission"));
    expect(m.frame()).toContain("Answered Codex");
  });

  it("sends a typed answer", async () => {
    const answerNeed = vi.fn(async () => undefined);
    const m = mount({ needsYou: [question] }, { answerNeed });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks you"));
    expect(m.frame()).toContain("or type an answer");
    m.r.stdin.write(DOWN);
    await vi.waitFor(() => expect(m.frame()).not.toMatch(/› Postgres/));
    m.r.stdin.write("use sqlite");
    await vi.waitFor(() => expect(m.frame()).toContain("use sqlite"));
    m.r.stdin.write("\r");
    await vi.waitFor(() =>
      expect(answerNeed).toHaveBeenCalledWith(sid(2), "n2", { text: "use sqlite" }),
    );
  });

  it("typing on an option goes to the text line", async () => {
    const answerNeed = vi.fn(async () => undefined);
    const m = mount({ needsYou: [question] }, { answerNeed });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks you"));
    m.r.stdin.write("no");
    await vi.waitFor(() => expect(m.frame()).toContain("› no"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(answerNeed).toHaveBeenCalledWith(sid(2), "n2", { text: "no" }));
  });

  it("answers in its own window only for an in-window need", async () => {
    const answerNeed = vi.fn(async () => undefined);
    const m = mount({ needsYou: [inWindow] }, { answerNeed });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () =>
      expect(m.frame()).toContain("Answer this in its own window."),
    );
    expect(m.frame()).not.toContain("Yes, once");
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).not.toContain("Answer this in its own window."));
    expect(answerNeed).not.toHaveBeenCalled();
  });

  it("does not offer to answer a need only the window can answer", async () => {
    const m = mount({ needsYou: [inWindow] });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, " ", () =>
      expect(m.frame()).toContain("Answer it in its own window."),
    );
    expect(m.frame()).not.toContain("Press y to answer.");
  });

  it("says where to answer for a session on another computer", async () => {
    const answerNeed = vi.fn(async () => undefined);
    const m = mount(
      { needsYou: [permission], remote: true, deviceName: "studio-linux" } as Partial<Session>,
      { answerNeed },
    );
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () =>
      expect(m.frame()).toContain("Answer this on studio-linux."),
    );
    expect(answerNeed).not.toHaveBeenCalled();
  });

  it("shows the reason and stays open when the answer fails", async () => {
    const answerNeed = vi.fn(async () => {
      throw new Error("It was already answered or timed out.");
    });
    const m = mount({ needsYou: [permission] }, { answerNeed });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks permission"));
    m.r.stdin.write("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("It was already answered or timed out."));
    expect(m.frame()).toContain("asks permission");
    m.r.stdin.write(ESC);
    await vi.waitFor(() => expect(m.frame()).not.toContain("asks permission"));
  });

  it("closes when the need clears, with a note", async () => {
    const m = mount({ needsYou: [permission] });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks permission"));
    const sessions = m.store
      .getState()
      .sessions.map((x) =>
        x.id === sid(2) ? ({ ...x, status: "idle", needsYou: undefined } as Session) : x,
      );
    m.store.set({ sessions });
    await vi.waitFor(() => expect(m.frame()).not.toContain("asks permission"));
    expect(m.frame()).toContain("isn't waiting on you now");
  });

  it("closes when its time runs out", async () => {
    const soon: Need = { ...permission, expiresAt: new Date(Date.now() + 400).toISOString() };
    const m = mount({ needsYou: [soon] });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    await pressUntil(m.r.stdin, "y", () => expect(m.frame()).toContain("asks permission"));
    await vi.waitFor(() => expect(m.frame()).not.toContain("asks permission"), { timeout: 3000 });
    expect(m.frame()).toContain("stopped waiting");
  });

  it("shows two needs of one session without repeated keys", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const m = mount({ needsYou: [permission, question] });
      await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
      await pressUntil(m.r.stdin, " ", () => expect(m.frame()).toContain("Waiting on you"));
      expect(err.mock.calls.flat().join(" ")).not.toContain("same key");
    } finally {
      err.mockRestore();
    }
  });

  it("says so when nothing waits on you", async () => {
    const m = mount({ status: "idle" });
    await pressUntil(m.r.stdin, DOWN, () => expect(m.frame()).toMatch(/› .*api-fix/));
    m.r.stdin.write("y");
    await vi.waitFor(() => expect(m.frame()).toContain("isn't waiting on you"));
  });
});

describe("helpers for the words", () => {
  it("sorts options", () => {
    const ids = sortedOptions(permission.options).map((o) => o.id);
    expect(ids).toEqual(["once", "always", "no"]);
  });

  it("puts the daemon's codes in plain words", () => {
    expect(answerErrorText({ code: -32002 })).toBe("It was already answered or timed out.");
    expect(answerErrorText({ code: -32006 })).toBe("Answer this in its own window.");
    expect(answerErrorText({ code: -32602 })).toContain("not accepted");
    expect(answerErrorText(new Error("boom\nmore"))).toBe("boom");
  });
});

function Opener({ actions }: { actions: AppActions }) {
  const dialog = useDialog();
  (globalThis as { __open?: () => void }).__open = () =>
    dialog.push(
      <WorkerAccessScreen
        actions={actions}
        onBack={() => undefined}
        onSaved={() => undefined}
        onFailed={() => undefined}
      />,
      { title: "Helper access", size: "large" },
    );
  return null;
}

describe("the lead's switch in Helper access", () => {
  it("turns on and saves", async () => {
    const setLeadAnswers = vi.fn(async () => undefined);
    const store = fakeStore({}, { setLeadAnswers });
    const r = renderAt(
      <Kit colour={false}>
        <DialogProvider>
          <Opener actions={store.actions} />
        </DialogProvider>
      </Kit>,
      100,
      30,
    );
    mounted.push(r);
    const frame = (): string => stripVTControlCharacters(r.lastFrame() ?? "");
    (globalThis as { __open?: () => void }).__open?.();
    await vi.waitFor(() => expect(frame()).toContain("Let the lead answer too"));
    expect(frame()).toContain("off: only you answer");
    await pressUntil(r.stdin, DOWN, () => expect(frame()).toMatch(/› Read and edit/));
    await pressUntil(r.stdin, DOWN, () => expect(frame()).toMatch(/› Everything/));
    await pressUntil(r.stdin, DOWN, () => expect(frame()).toMatch(/› Let the lead answer too/));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(setLeadAnswers).toHaveBeenCalledWith(true));
    await vi.waitFor(() => expect(frame()).toContain("the lead can answer"));
  });
});

describe("helper access wording", () => {
  it("says that only you answer, on Conveno's screen or in the lead's window", async () => {
    const store = fakeStore();
    const r = renderAt(
      <Kit colour={false}>
        <DialogProvider>
          <Opener actions={store.actions} />
        </DialogProvider>
      </Kit>,
      100,
      30,
    );
    mounted.push(r);
    const frame = (): string => stripVTControlCharacters(r.lastFrame() ?? "");
    (globalThis as { __open?: () => void }).__open?.();
    await vi.waitFor(() => expect(frame()).toContain("Let the lead answer too"));
    // Everything asks nothing, so it has no wait step: pick a level that does.
    await pressUntil(r.stdin, "\u001b[A", () => expect(frame()).toMatch(/› Read and edit/));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(frame()).toContain("Only you answer them."));
    expect(frame()).toContain("Conveno's screen and in the lead's window");
    expect(frame()).not.toContain("session that started the helper");
  });
});

describe("needLine case", () => {
  it("does not repeat the tool when only the case differs", () => {
    expect(needLine({ tool: "bash", text: "Bash: npm test" })).toBe("Bash: npm test");
    expect(needLine({ tool: "Bash", text: "npm test" })).toBe("Bash: npm test");
  });
});
