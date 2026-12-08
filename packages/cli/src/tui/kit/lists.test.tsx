import { render } from "ink-testing-library";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { MouseHub } from "../mouse.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider } from "../ui.js";
import { Buttons } from "./buttons.js";
import { type ChoiceItem, Choices } from "./choices.js";
import { showsWhole } from "./fit-check.js";
import { Kit } from "./harness.js";
import { Steps, stepsHeight } from "./steps.js";
import { createManualTicker } from "./ticker.js";

const ESC = "\u001b";
const DOWN = "\x1b[B";
const UP = "\x1b[A";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";

const press = (x: number, y: number) =>
  ({
    kind: "press",
    button: "left",
    x,
    y,
    delta: 0,
    shift: false,
    alt: false,
    ctrl: false,
  }) as const;

describe("Steps", () => {
  const rows = [
    { id: "a", label: "Find your CLIs", state: "done" as const, note: "3 found" },
    { id: "b", label: "Write the files", state: "working" as const },
    { id: "c", label: "Check", state: "failed" as const, note: "no write access" },
    { id: "d", label: "Start", state: "waiting" as const },
    { id: "e", label: "Extras", state: "skipped" as const },
  ];

  it("draws a glyph for every state, unicode", () => {
    const r = render(
      <Kit>
        <Steps rows={rows} width={40} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe(
      [
        "✓ Find your CLIs                 3 found",
        "● Write the files",
        "✗ Check                  no write access",
        "· Start",
        "○ Extras",
      ].join("\n"),
    );
  });

  it("draws a glyph for every state, ascii", () => {
    const r = render(
      <Kit ascii>
        <Steps rows={rows} width={40} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe(
      [
        "+ Find your CLIs                 3 found",
        "- Write the files",
        "x Check                  no write access",
        ". Start",
        "- Extras",
      ].join("\n"),
    );
  });

  it("turns the working marker as the ticker steps", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit ascii motion ticker={ticker}>
        <Steps rows={[{ id: "b", label: "Write", state: "working" }]} width={20} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("| Write");
    ticker.step(2);
    await flush();
    expect(r.lastFrame()).toBe("/ Write");
  });

  it("moves a note too long for its row under the label, wrapped, never cut", () => {
    const r = render(
      <Kit>
        <Steps
          width={30}
          rows={[
            { id: "a", label: "Files", state: "done", note: "a very long note that cannot fit" },
          ]}
        />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    const rows = frame.split("\n");
    expect(rows.length).toBe(
      stepsHeight(
        [{ id: "a", label: "Files", state: "done", note: "a very long note that cannot fit" }],
        30,
      ),
    );
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect([...row].length).toBeLessThanOrEqual(30);
    expect(frame).not.toContain("…");
    expect(showsWhole(frame, "a very long note that cannot fit")).toBe(true);
  });

  it("has no colour codes without colour", () => {
    const r = render(
      <Kit colour={false}>
        <Steps rows={rows} width={40} />
      </Kit>,
    );
    expect(r.lastFrame()).not.toContain(ESC);
  });
});

const items: ChoiceItem[] = [
  { id: "claude", label: "Claude Code", hint: "ready" },
  { id: "codex", label: "Codex" },
  { id: "grok", label: "Grok", disabled: true },
  { id: "opencode", label: "OpenCode" },
];

function Multi({
  onSubmit = () => undefined,
  initial = [],
}: {
  onSubmit?: (v: string[]) => void;
  initial?: string[];
}) {
  const [value, setValue] = useState<string[]>(initial);
  return <Choices items={items} multi value={value} onChange={setValue} onSubmit={onSubmit} />;
}

function Single({ onSubmit = () => undefined }: { onSubmit?: (v: string[]) => void }) {
  const [value, setValue] = useState<string[]>([]);
  return <Choices items={items} value={value} onChange={setValue} onSubmit={onSubmit} />;
}

describe("Choices", () => {
  it("draws multi markers, unicode and ascii", () => {
    const u = render(
      <Kit>
        <Choices
          items={items}
          multi
          value={["codex"]}
          onChange={() => {}}
          onSubmit={() => {}}
          width={30}
        />
      </Kit>,
    );
    expect(u.lastFrame()).toBe(
      ["› [ ] Claude Code  ready", "  [x] Codex", "  [-] Grok", "  [ ] OpenCode"].join("\n"),
    );
    const a = render(
      <Kit ascii>
        <Choices
          items={items}
          multi
          value={["codex"]}
          onChange={() => {}}
          onSubmit={() => {}}
          width={30}
        />
      </Kit>,
    );
    expect(a.lastFrame()).toBe(
      ["> [ ] Claude Code  ready", "  [x] Codex", "  [-] Grok", "  [ ] OpenCode"].join("\n"),
    );
  });

  it("draws the single marker on the focused row, unicode and ascii", () => {
    const u = render(
      <Kit>
        <Choices
          items={items}
          value={[]}
          onChange={() => {}}
          onSubmit={() => {}}
          width={30}
          focusIndex={1}
        />
      </Kit>,
    );
    expect(u.lastFrame()).toBe(
      ["  Claude Code  ready", "› Codex", "  Grok", "  OpenCode"].join("\n"),
    );
    const a = render(
      <Kit ascii>
        <Choices
          items={items}
          value={[]}
          onChange={() => {}}
          onSubmit={() => {}}
          width={30}
          focusIndex={1}
        />
      </Kit>,
    );
    expect(a.lastFrame()?.split("\n")[1]).toBe("> Codex");
  });

  it("moves with arrows and j/k, skips disabled rows, toggles with space", async () => {
    const r = render(
      <Kit>
        <Multi />
      </Kit>,
    );
    await flush();
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("› [ ] Codex"));
    await pressUntil(r.stdin, "j", () => expect(r.lastFrame()).toContain("› [ ] OpenCode"));
    await pressUntil(r.stdin, "k", () => expect(r.lastFrame()).toContain("› [ ] Codex"));
    await pressUntil(r.stdin, UP, () => expect(r.lastFrame()).toContain("› [ ] Claude Code"));
    await pressUntil(r.stdin, " ", () => expect(r.lastFrame()).toContain("› [x] Claude Code"));
    await pressUntil(r.stdin, " ", () => expect(r.lastFrame()).toContain("› [ ] Claude Code"));
  });

  it("does not toggle a disabled row", async () => {
    const onChange = vi.fn();
    const r = render(
      <Kit>
        <Choices
          items={items}
          multi
          value={[]}
          onChange={onChange}
          onSubmit={() => {}}
          focusIndex={2}
        />
      </Kit>,
    );
    await flush();
    r.stdin.write(" ");
    await flush();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("submits the picked ids on enter in multi mode", async () => {
    const onSubmit = vi.fn();
    const r = render(
      <Kit>
        <Multi onSubmit={onSubmit} initial={["codex"]} />
      </Kit>,
    );
    await flush();
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(["codex"]));
  });

  it("picks and submits the focused row on enter in single mode", async () => {
    const onSubmit = vi.fn();
    const r = render(
      <Kit>
        <Single onSubmit={onSubmit} />
      </Kit>,
    );
    await flush();
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("› Codex"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(["codex"]));
  });

  it("follows a controlled focusIndex", () => {
    const r = render(
      <Kit>
        <Choices
          items={items}
          multi
          value={[]}
          onChange={() => {}}
          onSubmit={() => {}}
          focusIndex={3}
        />
      </Kit>,
    );
    expect(r.lastFrame()).toContain("› [ ] OpenCode");
  });

  it("toggles a row on click in multi mode", async () => {
    const hub = new MouseHub();
    const r = render(
      <MouseProvider value={hub}>
        <Kit>
          <Multi />
        </Kit>
      </MouseProvider>,
    );
    await hubReady(hub, "click", 4, 1);
    hub.dispatch(press(4, 1));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› [x] Codex"));
    hub.dispatch(press(4, 1));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("› [ ] Codex"));
  });

  it("picks and submits on click in single mode, and ignores disabled rows", async () => {
    const hub = new MouseHub();
    const onSubmit = vi.fn();
    render(
      <MouseProvider value={hub}>
        <Kit>
          <Single onSubmit={onSubmit} />
        </Kit>
      </MouseProvider>,
    );
    await hubReady(hub, "click", 4, 2);
    hub.dispatch(press(4, 2));
    await flush();
    expect(onSubmit).not.toHaveBeenCalled();
    hub.dispatch(press(4, 3));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith(["opencode"]));
  });

  it("has no colour codes without colour", () => {
    const r = render(
      <Kit colour={false}>
        <Multi initial={["codex"]} />
      </Kit>,
    );
    expect(r.lastFrame()).not.toContain(ESC);
  });
});

const buttons = [
  { id: "yes", label: "Yes" },
  { id: "no", label: "No" },
  { id: "later", label: "Later" },
];

function Pick({ onSubmit = () => undefined }: { onSubmit?: (id: string) => void }) {
  const [value, setValue] = useState("yes");
  return <Buttons items={buttons} value={value} onChange={setValue} onSubmit={onSubmit} />;
}

describe("Buttons", () => {
  it("highlights the default, in unicode and ascii alike", () => {
    const r = render(
      <Kit>
        <Pick />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("[ Yes ]  No    Later");
    const a = render(
      <Kit ascii>
        <Pick />
      </Kit>,
    );
    expect(a.lastFrame()).toBe("[ Yes ]  No    Later");
  });

  it("moves with arrows and tab, wraps, and submits on enter", async () => {
    const onSubmit = vi.fn();
    const r = render(
      <Kit>
        <Pick onSubmit={onSubmit} />
      </Kit>,
    );
    await flush();
    await pressUntil(r.stdin, RIGHT, () => expect(r.lastFrame()).toContain("[ No ]"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("[ Later ]"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("[ Yes ]"));
    await pressUntil(r.stdin, LEFT, () => expect(r.lastFrame()).toContain("[ Later ]"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("later"));
  });

  it("selects and submits a button on click", async () => {
    const hub = new MouseHub();
    const onSubmit = vi.fn();
    const r = render(
      <MouseProvider value={hub}>
        <Kit>
          <Pick onSubmit={onSubmit} />
        </Kit>
      </MouseProvider>,
    );
    // "[ Yes ]" is 7 cells, then "  No  " starts at column 7.
    await hubReady(hub, "click", 9, 0);
    hub.dispatch(press(9, 0));
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith("no"));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ No ]"));
  });

  it("has no colour codes without colour", () => {
    const r = render(
      <Kit colour={false}>
        <Pick />
      </Kit>,
    );
    expect(r.lastFrame()).not.toContain(ESC);
  });
});
