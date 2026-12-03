import type { ModelMenu } from "@conveno/core";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, ModelMenuProbe, WorkerModelsData } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { createManualTicker } from "../kit/ticker.js";
import { flush, pressUntil } from "../test-helpers.js";
import { fakeStore } from "./fixtures.js";
import { WorkerModelsScreen } from "./models.js";

const ESC = "\x1b";

const MENU: ModelMenu = {
  models: [
    { value: "sonnet", name: "Sonnet" },
    { value: "opus", name: "Opus" },
  ],
  efforts: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
  current: { model: "sonnet" },
  at: "2026-12-03T00:00:00.000Z",
};

const DATA: WorkerModelsData = {
  clis: [
    { cli: "claude", name: "Claude Code" },
    { cli: "codex", name: "Codex" },
  ],
  choices: { codex: { model: "gpt-5", effort: "high" } },
  menus: {},
};

function mount(over: Partial<WorkerModelsData> = {}, actions: Partial<AppActions> = {}) {
  const store = fakeStore(
    {},
    {
      getWorkerModels: async () => ({ ...DATA, ...over }),
      ...actions,
    },
  );
  const onBack = vi.fn();
  const onSaved = vi.fn();
  const onFailed = vi.fn();
  const r = render(
    <Kit ascii={false} motion={false} ticker={createManualTicker()}>
      <WorkerModelsScreen
        actions={store.actions}
        height={8}
        onBack={onBack}
        onSaved={onSaved}
        onFailed={onFailed}
      />
    </Kit>,
  );
  const frame = (): string => r.lastFrame() ?? "";
  const key = async (k: string): Promise<void> => {
    r.stdin.write(k);
    await flush(4);
  };
  /**
   * For the first key on a step that just appeared: its list attaches its key handler after the
   * frame is drawn, so the key is sent again until `check` passes.
   */
  const press = (k: string, check: () => void): Promise<void> => pressUntil(r.stdin, k, check);
  /** The row that shows `text` has the selection marker. */
  const selected = (text: string) => () =>
    expect(
      frame()
        .split("\n")
        .find((l) => l.includes(text)) ?? "",
    ).toMatch(/› /);
  return { r, frame, key, press, selected, onBack, onSaved, onFailed };
}

const ok = (menu: ModelMenu = MENU): ModelMenuProbe => ({ ok: true, menu });

describe("WorkerModelsScreen", () => {
  it("lists the CLIs with their default, or CLI default", async () => {
    const m = mount();
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    expect(m.frame()).toMatch(/Claude Code\s+CLI default/);
    expect(m.frame()).toMatch(/Codex\s+gpt-5 · high/);
  });

  it("shows a remembered menu without asking the CLI", async () => {
    const probe = vi.fn(async () => ok());
    const m = mount({ menus: { claude: MENU } }, { probeModelMenu: probe });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Opus"));
    expect(m.frame()).toContain("CLI default");
    expect(probe).not.toHaveBeenCalled();
  });

  it("asks the CLI once when nothing is remembered, and remembers the answer", async () => {
    let answer: (r: ModelMenuProbe) => void = () => undefined;
    const probe = vi.fn(() => new Promise<ModelMenuProbe>((res) => (answer = res)));
    const remember = vi.fn(async () => undefined);
    const m = mount({}, { probeModelMenu: probe, rememberModelMenu: remember });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Asking Claude Code for its models…"));
    answer(ok());
    await vi.waitFor(() => expect(m.frame()).toContain("Opus"));
    expect(probe).toHaveBeenCalledTimes(1);
    expect(remember).toHaveBeenCalledWith("claude", MENU);
    // Back and in again: remembered, not asked.
    await m.key(ESC);
    await vi.waitFor(() => expect(m.frame()).toContain("effort background workers"));
    await m.press("\r", () => expect(m.frame()).toContain("Opus"));
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("r asks the CLI again", async () => {
    const second: ModelMenu = { ...MENU, models: [{ value: "haiku", name: "Haiku" }] };
    const probe = vi.fn(async () => ok(second));
    const m = mount({ menus: { claude: MENU } }, { probeModelMenu: probe });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Opus"));
    await m.key("r");
    await vi.waitFor(() => expect(m.frame()).toContain("Haiku"));
    expect(m.frame()).not.toContain("Opus");
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("saves the model and the effort, and says so", async () => {
    const set = vi.fn(async () => undefined);
    const m = mount({ menus: { claude: MENU } }, { setWorkerModels: set });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Opus"));
    // CLI default, Sonnet, Opus.
    await m.press("j", m.selected("Sonnet"));
    await m.key("j");
    await m.key("\r");
    await m.press("j", m.selected("Low"));
    await m.key("j");
    await m.key("\r");
    await vi.waitFor(() =>
      expect(set).toHaveBeenCalledWith({
        claude: { model: "opus", effort: "high" },
        codex: { model: "gpt-5", effort: "high" },
      }),
    );
    await vi.waitFor(() =>
      expect(m.onSaved).toHaveBeenCalledWith("Claude Code workers: opus · high"),
    );
  });

  it("skips the effort step when the CLI offers none", async () => {
    const set = vi.fn(async () => undefined);
    const menu: ModelMenu = { ...MENU, efforts: [] };
    const m = mount({ menus: { claude: menu } }, { setWorkerModels: set });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Opus"));
    await m.press("j", m.selected("Sonnet"));
    await m.key("\r");
    await vi.waitFor(() =>
      expect(set).toHaveBeenCalledWith({
        claude: { model: "sonnet" },
        codex: { model: "gpt-5", effort: "high" },
      }),
    );
  });

  it("CLI default clears the entry, and the setting when nothing is left", async () => {
    const set = vi.fn(async () => undefined);
    const m = mount(
      { choices: { codex: { model: "gpt-5" } }, menus: { codex: MENU } },
      { setWorkerModels: set },
    );
    await m.press("j", m.selected("Codex"));
    await m.key("\r");
    await vi.waitFor(() => expect(m.frame()).toContain("Codex model"));
    // Starts on "CLI default" because gpt-5 is not in the menu; pick it, then default effort.
    await m.press("\r", () => expect(m.frame()).toContain("Codex effort"));
    await m.press("\r", () => expect(set).toHaveBeenCalledWith({}));
    await vi.waitFor(() => expect(m.onSaved).toHaveBeenCalledWith("Codex workers: CLI default"));
  });

  it("stops the probe on esc and when the screen closes", async () => {
    const signals: AbortSignal[] = [];
    const probe = vi.fn(
      (_cli: string, signal?: AbortSignal) =>
        new Promise<ModelMenuProbe>(() => {
          if (signal) signals.push(signal);
        }),
    );
    const m = mount({}, { probeModelMenu: probe as AppActions["probeModelMenu"] });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(signals).toHaveLength(1));
    await m.key(ESC);
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await m.press("\r", () => expect(signals).toHaveLength(2));
    expect(signals[1]?.aborted).toBe(false);
    m.r.unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it("lists a model called default apart from the CLI default row", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const menu: ModelMenu = {
      ...MENU,
      models: [{ value: "default", name: "Default" }, ...MENU.models],
    };
    const m = mount({ menus: { claude: menu } });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Default"));
    expect(m.frame()).toContain("CLI default");
    const dupes = errors.mock.calls.filter((c) => String(c[0]).includes("same key"));
    errors.mockRestore();
    expect(dupes).toEqual([]);
  });

  it("shows the probe's message and stays usable", async () => {
    const probe = vi.fn(
      async (): Promise<ModelMenuProbe> => ({
        ok: false,
        message: "Authentication required",
      }),
    );
    const m = mount({}, { probeModelMenu: probe });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Authentication required"));
    expect(m.frame()).toContain("Claude Code did not list its models.");
    await m.key("r");
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    await m.key(ESC);
    await vi.waitFor(() => expect(m.frame()).toContain("effort background workers"));
    await m.key(ESC);
    await vi.waitFor(() => expect(m.onBack).toHaveBeenCalled());
  });

  it("filters a long model list as you type, and keeps j, k and r until then", async () => {
    const long: ModelMenu = {
      ...MENU,
      models: [
        ...MENU.models,
        { value: "kimi-k2", name: "Kimi K2" },
        { value: "glm-4.6", name: "GLM 4.6" },
        { value: "qwen3-coder", name: "Qwen3 Coder" },
      ],
      efforts: [],
    };
    const set = vi.fn(async () => undefined);
    const m = mount({ menus: { claude: long } }, { setWorkerModels: set });
    await vi.waitFor(() => expect(m.frame()).toContain("Claude Code"));
    await m.press("\r", () => expect(m.frame()).toContain("Qwen3 Coder"));
    expect(m.frame()).toContain("Type to filter");
    await m.key("q");
    await m.key("w");
    await vi.waitFor(() => expect(m.frame()).not.toContain("Sonnet"));
    expect(m.frame()).toContain("Qwen3 Coder");
    // Once typing, k is a letter: "/k" finds Kimi.
    await m.key(ESC);
    await vi.waitFor(() => expect(m.frame()).toContain("Sonnet"));
    await m.key("/");
    await m.key("k");
    await vi.waitFor(() => expect(m.frame()).not.toContain("Sonnet"));
    expect(m.frame()).toContain("› Kimi K2");
    await m.key("\r");
    await vi.waitFor(() =>
      expect(set).toHaveBeenCalledWith({
        claude: { model: "kimi-k2" },
        codex: { model: "gpt-5", effort: "high" },
      }),
    );
  });
});
