import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, Checkup } from "../contract.js";
import { Kit, renderAt } from "../kit/harness.js";
import { DialogProvider } from "../kit/index.js";
import { flush, pressUntil } from "../test-helpers.js";
import { CheckupScreen } from "./checkup.js";
import type { HomeDeps } from "./deps.js";
import { fakeSession, fakeStore } from "./fixtures.js";
import { Home } from "./Home.js";
import { HelperDownloadsScreen } from "./helpers.js";
import { PickList } from "./parts.js";
import { StartHelperScreen } from "./start.js";

const ESC = "\x1b";
const DOWN = "\x1b[B";

const deps: HomeDeps = {
  signIn: async () => undefined,
  signOut: async () => undefined,
  stopService: async () => undefined,
  startService: async () => undefined,
  restartService: async () => undefined,
  loginStart: async () => true,
  removeSetup: async () => undefined,
};

function mountScreen(
  node: (s: ReturnType<typeof fakeStore>) => React.ReactElement,
  actions: Partial<AppActions> = {},
) {
  const store = fakeStore({}, actions);
  const r = render(
    <Kit>
      <DialogProvider>{node(store)}</DialogProvider>
    </Kit>,
  );
  const frame = (): string => r.lastFrame() ?? "";
  return { r, store, frame, press: (k: string, c: () => void) => pressUntil(r.stdin, k, c) };
}

async function type(m: { r: { stdin: { write(s: string): void } } }, text: string): Promise<void> {
  await flush();
  for (const ch of text) {
    m.r.stdin.write(ch);
    await flush(2);
  }
}

/** Arrow up until the row with `label` is the one picked. */
async function upTo(
  m: { r: { stdin: { write(s: string): void } }; frame(): string },
  label: string,
): Promise<void> {
  for (let i = 0; i < 12 && !m.frame().includes(`› ${label}`); i++) {
    m.r.stdin.write(DOWN.replace("B", "A"));
    await flush(2);
  }
  expect(m.frame()).toContain(`› ${label}`);
}

const tools = [
  { cli: "claude", name: "Claude Code" },
  { cli: "codex", name: "Codex" },
];

describe("start a helper", () => {
  it("picks a tool, takes the task and starts it with the defaults", async () => {
    const spawn = vi.fn(async () => ({ name: "codex-2" }));
    const onStarted = vi.fn();
    const m = mountScreen(
      (s) => (
        <StartHelperScreen
          actions={s.actions}
          tools={tools}
          onBack={() => undefined}
          onStarted={onStarted}
        />
      ),
      { spawn },
    );
    expect(m.frame()).toContain("Which tool should do");
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Codex/));
    await m.press("\r", () => expect(m.frame()).toContain("What should Codex do?"));
    await type(m, "check the tests");
    await m.press("\r", () => expect(m.frame()).toContain("Start Codex?"));
    expect(m.frame()).toContain("Works in ~/code");
    expect(m.frame()).toContain("Task: check the tests");
    await m.press("\r", () => expect(onStarted).toHaveBeenCalledWith("Codex", "codex-2"));
    expect(spawn).toHaveBeenCalledWith({
      cli: "codex",
      cwd: "",
      window: false,
      prompt: "check the tests",
    });
  });

  it("sends the access and model that were picked", async () => {
    const spawn = vi.fn(async () => ({ name: "claude-1" }));
    const m = mountScreen(
      (s) => (
        <StartHelperScreen
          actions={s.actions}
          tools={[tools[0] as never]}
          onBack={() => undefined}
          onStarted={() => undefined}
        />
      ),
      { spawn },
    );
    await type(m, "review it");
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› What it may do/));
    await m.press("\r", () => expect(m.frame()).toContain("What may it do?"));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Read only/));
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(m.frame()).toMatch(/What it may do\s+Read only/);
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Model/));
    await m.press("\r", () => expect(m.frame()).toContain("Which model?"));
    await type(m, "sonnet");
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(m.frame()).toMatch(/Model\s+sonnet/);
    await m.press(ESC, () => expect(m.frame()).toContain("What should Claude Code do?"));
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    m.r.stdin.write(DOWN.replace("B", "A"));
    await m.press("\r", () => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith({
      cli: "claude",
      cwd: "",
      window: false,
      prompt: "review it",
      access: "read",
      model: "sonnet",
    });
  });

  const startClaude = (actions: Partial<AppActions>, onStarted = () => undefined) =>
    mountScreen(
      (s) => (
        <StartHelperScreen
          actions={s.actions}
          tools={[tools[0] as never]}
          onBack={() => undefined}
          onStarted={onStarted}
        />
      ),
      actions,
    );
  const toOptions = async (m: ReturnType<typeof startClaude>) => {
    await type(m, "review it");
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
  };

  it("takes an effort typed in the tool's own words", async () => {
    const spawn = vi.fn(async () => ({ name: "claude-1" }));
    const m = startClaude({ spawn });
    await toOptions(m);
    expect(m.frame()).toMatch(/Effort\s+default/);
    for (let i = 0; i < 3; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Effort/));
    await m.press("\r", () => expect(m.frame()).toContain("How hard should it think?"));
    await type(m, "high");
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(m.frame()).toMatch(/Effort\s+high/);
    await upTo(m, "Start Claude Code");
    await m.press("\r", () => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith({
      cli: "claude",
      cwd: "",
      window: false,
      prompt: "review it",
      effort: "high",
    });
  });

  it("offers the efforts the tool listed, with the default first", async () => {
    const spawn = vi.fn(async () => ({ name: "claude-1" }));
    const menu = {
      models: [],
      efforts: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
      current: {},
      at: "2026-12-01T10:00:00.000Z",
    };
    const m = startClaude({
      spawn,
      getWorkerModels: async () =>
        ({
          clis: [{ cli: "claude", name: "Claude Code" }],
          choices: { claude: { effort: "low" } },
          menus: { claude: menu },
        }) as never,
    });
    await toOptions(m);
    // The saved default shows until another is picked.
    await vi.waitFor(() => expect(m.frame()).toMatch(/Effort\s+low/));
    for (let i = 0; i < 3; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Effort/));
    await m.press("\r", () => expect(m.frame()).toContain("How hard should it think?"));
    expect(m.frame()).toMatch(/› My default\s+low/);
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Low/));
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› High/));
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(m.frame()).toMatch(/Effort\s+high/);
    await upTo(m, "Start Claude Code");
    await m.press("\r", () => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ effort: "high", cwd: "" }));
  });

  it("starts in the folder that was typed, once it is checked", async () => {
    const spawn = vi.fn(async () => ({ name: "claude-1" }));
    const resolveFolder = vi.fn(async () => "/home/me/code/api");
    const m = startClaude({ spawn, resolveFolder });
    await toOptions(m);
    expect(m.frame()).toMatch(/Folder\s+default/);
    for (let i = 0; i < 4; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Folder/));
    await m.press("\r", () => expect(m.frame()).toContain("Which folder should it work in?"));
    await type(m, "~/code/api");
    await m.press("\r", () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(resolveFolder).toHaveBeenCalledWith("~/code/api");
    expect(m.frame()).toContain("Works in ~/code/api");
    expect(m.frame()).toMatch(/Folder\s+your folder/);
    await upTo(m, "Start Claude Code");
    await m.press("\r", () => expect(spawn).toHaveBeenCalled());
    expect(spawn).toHaveBeenCalledWith({
      cli: "claude",
      cwd: "/home/me/code/api",
      window: false,
      prompt: "review it",
    });
  });

  it("says why a folder is not accepted, and does not start there", async () => {
    const spawn = vi.fn(async () => ({ name: "claude-1" }));
    const m = startClaude({
      spawn,
      resolveFolder: async () => {
        throw new Error("There is no folder called ~/nope.");
      },
    });
    await toOptions(m);
    for (let i = 0; i < 4; i++) await m.press(DOWN, () => undefined);
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Folder/));
    await m.press("\r", () => expect(m.frame()).toContain("Which folder should it work in?"));
    await type(m, "~/nope");
    await m.press("\r", () => expect(m.frame()).toContain("There is no folder called ~/nope."));
    expect(m.frame()).toContain("Which folder should it work in?");
    // Esc leaves the typed text behind: the folder stays the default.
    await m.press(ESC, () => expect(m.frame()).toContain("Start Claude Code?"));
    expect(m.frame()).toMatch(/Folder\s+default/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("asks for a task before going on", async () => {
    const m = mountScreen((s) => (
      <StartHelperScreen
        actions={s.actions}
        tools={tools.slice(0, 1)}
        onBack={() => undefined}
        onStarted={() => undefined}
      />
    ));
    await flush();
    await m.press("\r", () => expect(m.frame()).toContain("Say what it should do."));
    expect(m.frame()).not.toContain("Start Claude Code?");
  });

  it("goes back a step with esc, and out with esc on the first one", async () => {
    const onBack = vi.fn();
    const m = mountScreen((s) => (
      <StartHelperScreen
        actions={s.actions}
        tools={tools}
        onBack={onBack}
        onStarted={() => undefined}
      />
    ));
    await m.press("\r", () => expect(m.frame()).toContain("What should Claude Code do?"));
    await m.press(ESC, () => expect(m.frame()).toContain("Which tool should do"));
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });

  it("says why it could not start, and tries again", async () => {
    const spawn = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("Codex's helper add-on is missing. Turn on Helper downloads."),
      )
      .mockResolvedValueOnce({ name: "codex-3" });
    const onStarted = vi.fn();
    const m = mountScreen(
      (s) => (
        <StartHelperScreen
          actions={s.actions}
          tools={tools.slice(1)}
          onBack={() => undefined}
          onStarted={onStarted}
        />
      ),
      { spawn },
    );
    await type(m, "go");
    await m.press("\r", () => expect(m.frame()).toContain("Start Codex?"));
    await m.press("\r", () => expect(m.frame()).toContain("Couldn't start Codex."));
    expect(m.frame()).toContain("Turn on Helper downloads.");
    await m.press("\r", () => expect(onStarted).toHaveBeenCalledWith("Codex", "codex-3"));
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe("start a helper: plain errors and greyed tools", () => {
  const codexAlone = (spawn: AppActions["spawn"], extra: { onOpenDownloads?: () => void } = {}) =>
    mountScreen(
      (s) => (
        <StartHelperScreen
          actions={s.actions}
          tools={tools.slice(1)}
          onBack={() => undefined}
          onStarted={() => undefined}
          {...extra}
        />
      ),
      { spawn },
    );

  it("words a folder outside home in plain words, without --cwd", async () => {
    const spawn = vi.fn().mockRejectedValue(
      Object.assign(
        new Error("The current folder /srv is outside your home folder. Pass --cwd <folder>."),
        {
          code: "outside-home",
        },
      ),
    );
    const m = codexAlone(spawn);
    await type(m, "go");
    await m.press("\r", () => expect(m.frame()).toContain("Start Codex?"));
    await m.press("\r", () => expect(m.frame()).toContain("Couldn't start Codex."));
    expect(m.frame()).toContain("This folder is outside");
    expect(m.frame()).not.toContain("--cwd");
  });

  it("offers to open Helper downloads when the add-on is missing", async () => {
    const spawn = vi.fn().mockRejectedValue(
      Object.assign(new Error("Run conveno init ... Or use --window."), {
        code: "adapter-missing",
      }),
    );
    const onOpenDownloads = vi.fn();
    const m = codexAlone(spawn, { onOpenDownloads });
    await type(m, "go");
    await m.press("\r", () => expect(m.frame()).toContain("Start Codex?"));
    await m.press("\r", () => expect(m.frame()).toContain("Codex needs its helper add-on."));
    expect(m.frame()).not.toContain("--window");
    expect(m.frame()).toContain("open Helper downloads");
    await m.press("d", () => expect(onOpenDownloads).toHaveBeenCalled());
  });

  it("clears the error when going back a step", async () => {
    const m = mountScreen((s) => (
      <StartHelperScreen
        actions={s.actions}
        tools={tools}
        onBack={() => undefined}
        onStarted={() => undefined}
      />
    ));
    await m.press("\r", () => expect(m.frame()).toContain("What should Claude Code do?"));
    await m.press("\r", () => expect(m.frame()).toContain("Say what it should do."));
    await m.press(ESC, () => expect(m.frame()).toContain("Which tool should do"));
    expect(m.frame()).not.toContain("Say what it should do.");
    await m.press("\r", () => expect(m.frame()).toContain("What should Claude Code do?"));
    expect(m.frame()).not.toContain("Say what it should do.");
  });

  it("lists a tool that needs its add-on greyed with the reason, and does not pick it", async () => {
    const m = mountScreen((s) => (
      <StartHelperScreen
        actions={s.actions}
        tools={[
          tools[0] as (typeof tools)[0],
          { ...(tools[1] as (typeof tools)[0]), blocked: "adapter-missing" },
        ]}
        onBack={() => undefined}
        onStarted={() => undefined}
      />
    ));
    expect(m.frame()).toContain("Codex");
    expect(m.frame()).toContain("needs its helper add-on");
    await m.press(DOWN, () => expect(m.frame()).toMatch(/› Codex/));
    await m.press("\r", () => undefined);
    await flush();
    expect(m.frame()).toContain("Which tool should do");
  });

  it("does not skip the tool step for a single tool that cannot start", async () => {
    const m = mountScreen((s) => (
      <StartHelperScreen
        actions={s.actions}
        tools={[{ cli: "codex", name: "Codex", blocked: "no-npx" }]}
        onBack={() => undefined}
        onStarted={() => undefined}
      />
    ));
    expect(m.frame()).toContain("Which tool should do");
    expect(m.frame()).toContain("needs Node.js first");
  });
});

describe("check setup", () => {
  const checkup: Checkup = {
    groups: [
      { title: "Conveno", lines: [{ level: "ok", text: "Conveno is running" }] },
      {
        title: "Codex",
        note: "0.5.0",
        lines: [{ level: "warn", text: "Needs a quick update", fixId: "init:codex" }],
      },
      {
        title: "Claude Code",
        lines: [
          { level: "ok", text: "Set up and working" },
          { level: "info", text: "It wakes up when a message comes in." },
        ],
      },
    ],
  };

  it("groups the lines per tool and starts on the one that needs a fix", async () => {
    const m = mountScreen(
      (s) => (
        <CheckupScreen
          actions={s.actions}
          onFix={() => undefined}
          onBack={() => undefined}
          onSetUp={() => undefined}
        />
      ),
      {
        getCheckup: async () => checkup,
      },
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Codex"));
    const f = m.frame();
    expect(f).toContain("1 thing needs a look.");
    expect(f).toContain("✓ Conveno is running");
    expect(f).toContain("▲ Needs a quick update");
    expect(f.indexOf("Conveno")).toBeLessThan(f.indexOf("Codex"));
    expect(f.indexOf("Codex")).toBeLessThan(f.indexOf("Claude Code"));
    expect(f).toMatch(/›\s+▲ Needs a quick update/);
  });

  it("fixes the one picked and reads the check again afterwards", async () => {
    const getCheckup = vi.fn(async () => checkup);
    const onFix = vi.fn((_p: unknown, after: () => void) => after());
    const m = mountScreen(
      (s) => (
        <CheckupScreen
          actions={s.actions}
          onFix={onFix}
          onBack={() => undefined}
          onSetUp={() => undefined}
        />
      ),
      {
        getCheckup,
      },
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Needs a quick update"));
    await m.press("\r", () => expect(onFix).toHaveBeenCalled());
    expect(onFix.mock.calls[0]?.[0]).toEqual([{ fixId: "init:codex", label: "Codex" }]);
    await vi.waitFor(() => expect(getCheckup).toHaveBeenCalledTimes(2));
  });

  it("says everything is fine when nothing needs a look, and goes back with esc", async () => {
    const onBack = vi.fn();
    const m = mountScreen(
      (s) => (
        <CheckupScreen
          actions={s.actions}
          onFix={() => undefined}
          onBack={onBack}
          onSetUp={() => undefined}
        />
      ),
      {
        getCheckup: async () => ({ groups: [checkup.groups[0] as never] }),
      },
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Everything looks fine."));
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });

  it("says when the check could not be read, and tries again", async () => {
    const getCheckup = vi
      .fn()
      .mockRejectedValueOnce(new Error("Conveno can't be reached."))
      .mockResolvedValueOnce(checkup);
    const m = mountScreen(
      (s) => (
        <CheckupScreen
          actions={s.actions}
          onFix={() => undefined}
          onBack={() => undefined}
          onSetUp={() => undefined}
        />
      ),
      {
        getCheckup,
      },
    );
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno can't be reached."));
    await m.press("r", () => expect(m.frame()).toContain("Needs a quick update"));
  });
});

describe("helper downloads", () => {
  it("shows the current choice, explains it, and saves on", async () => {
    const setHelpers = vi.fn(async () => undefined);
    const onSaved = vi.fn();
    const m = mountScreen(
      (s) => (
        <HelperDownloadsScreen
          actions={s.actions}
          onBack={() => undefined}
          onSaved={onSaved}
          onFailed={() => undefined}
        />
      ),
      { setHelpers },
    );
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Off/));
    expect(m.frame().replace(/\s+/g, " ")).toContain("small add-on to run");
    await m.press("\x1b[A", () => expect(m.frame()).toMatch(/› On/));
    await m.press("\r", () => expect(onSaved).toHaveBeenCalledWith(true));
    expect(setHelpers).toHaveBeenCalledWith(true);
  });

  it("starts on On when it is on, and goes back with esc", async () => {
    const onBack = vi.fn();
    const m = mountScreen(
      (s) => (
        <HelperDownloadsScreen
          actions={s.actions}
          onBack={onBack}
          onSaved={() => undefined}
          onFailed={() => undefined}
        />
      ),
      { getExtras: async () => ({ helpers: true }) },
    );
    await vi.waitFor(() => expect(m.frame()).toMatch(/› On/));
    await m.press(ESC, () => expect(onBack).toHaveBeenCalled());
  });

  it("reports a save that failed", async () => {
    const onFailed = vi.fn();
    const m = mountScreen(
      (s) => (
        <HelperDownloadsScreen
          actions={s.actions}
          onBack={() => undefined}
          onSaved={() => undefined}
          onFailed={onFailed}
        />
      ),
      { setHelpers: async () => Promise.reject(new Error("no")) },
    );
    await vi.waitFor(() => expect(m.frame()).toMatch(/› Off/));
    await m.press("\r", () => expect(onFailed).toHaveBeenCalled());
  });
});

describe("on home", () => {
  const ready = (cli: string, label: string) => ({
    cli,
    label,
    status: "ready" as const,
    chosen: true,
  });
  function mountHome(
    state: Partial<AppState>,
    actions: Partial<AppActions> = {},
    size = { columns: 100, rows: 30 },
  ) {
    const store = fakeStore(state, actions);
    const r = renderAt(
      <Kit colour={false}>
        <DialogProvider>
          <Home store={store} deps={deps} onSetup={() => undefined} onQuit={() => undefined} />
        </DialogProvider>
      </Kit>,
      size.columns,
      size.rows,
    );
    const frame = (): string => r.lastFrame() ?? "";
    return { r, frame, press: (k: string, c: () => void) => pressUntil(r.stdin, k, c) };
  }
  const setup = { clis: [ready("claude", "Claude Code"), ready("codex", "Codex")], health: [] };
  const main = fakeSession(1, { name: "main" });
  const worker = fakeSession(2, {
    cli: "codex",
    name: "api-fix",
    spawned: true,
    helper: true,
    deliveryTier: "acp",
  });

  it("n opens the helper dialog and esc closes it", async () => {
    const m = mountHome({ sessions: [main], setup });
    await m.press("n", () => expect(m.frame()).toContain("Which tool should do"));
    await m.press(ESC, () => expect(m.frame()).not.toContain("Which tool should do"));
  });

  it("the menu lists the new items", async () => {
    const m = mountHome({ sessions: [main], setup });
    await m.press("/", () => expect(m.frame()).toContain("Start a helper"));
    expect(m.frame()).toContain("Your tools");
    expect(m.frame()).toContain("Helper settings");
  });

  it("the key list explains the new keys", async () => {
    const m = mountHome({ sessions: [main], setup }, {}, { columns: 100, rows: 40 });
    await m.press("?", () => expect(m.frame()).toContain("start a new helper"));
    expect(m.frame()).toContain("stop a helper");
    expect(m.frame()).toContain("check your tools");
  });

  it("says so when no tool is ready to run a helper", async () => {
    const m = mountHome({ sessions: [main], setup: { clis: [], health: [] } });
    await m.press("n", () => expect(m.frame()).toContain("No tool is ready"));
  });

  it("s stops a helper after asking, and keeps it on No", async () => {
    const stop = vi.fn(async () => undefined);
    const m = mountHome({ sessions: [worker], setup }, { stop });
    await m.press("s", () => expect(m.frame()).toContain("Stop api-fix?"));
    await m.press("n", () => expect(m.frame()).not.toContain("Stop api-fix?"));
    expect(stop).not.toHaveBeenCalled();
    await m.press("s", () => expect(m.frame()).toContain("Stop api-fix?"));
    await m.press("y", () => expect(stop).toHaveBeenCalledWith(worker.id));
    await vi.waitFor(() => expect(m.frame()).toContain("Stopped api-fix."));
  });

  it("says why a stop failed", async () => {
    const m = mountHome(
      { sessions: [worker], setup },
      {
        stop: async () =>
          Promise.reject(
            new Error("That one runs in its own window. Close the window to stop it."),
          ),
      },
    );
    await m.press("s", () => expect(m.frame()).toContain("Stop api-fix?"));
    await m.press("y", () => expect(m.frame()).toContain("runs in its own window"));
  });

  it("will not stop a session that runs in its own window", async () => {
    const stop = vi.fn(async () => undefined);
    const m = mountHome({ sessions: [main], setup }, { stop });
    await m.press("s", () => expect(m.frame()).toContain("runs in its own window"));
    expect(stop).not.toHaveBeenCalled();
  });

  it("c opens the setup check", async () => {
    const m = mountHome(
      { sessions: [main], setup },
      {
        getCheckup: async () => ({
          groups: [{ title: "Conveno", lines: [{ level: "ok", text: "Conveno is running" }] }],
        }),
      },
    );
    await m.press("c", () => expect(m.frame()).toContain("Conveno is running"));
  });

  it("fits 60 by 20", async () => {
    const m = mountHome({ sessions: [main], setup }, {}, { columns: 60, rows: 20 });
    await m.press("n", () => expect(m.frame()).toContain("Which tool should do"));
    for (const l of m.frame().split("\n")) expect(l.length).toBeLessThanOrEqual(60);
  });
});

describe("PickList", () => {
  it("gives a line without a hint the whole width, so it is not cut early", () => {
    const text = "Blocked: too old, update it first (needs 2.1.139 or newer)";
    const r = renderAt(
      <Kit>
        <PickList
          rows={[
            { id: "a", label: "Claude Code", note: "1.0.0" },
            { id: "b", label: `  ✗ ${text}` },
          ]}
          selected={0}
          width={76}
          height={5}
          onSelect={() => undefined}
        />
      </Kit>,
      80,
    );
    expect(r.lastFrame()).toContain(text);
    expect(r.lastFrame()).toMatch(/Claude Code +1\.0\.0/);
  });
});
