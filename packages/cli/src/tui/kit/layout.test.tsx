import { Text } from "ink";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush } from "../test-helpers.js";
import { Frame, TOO_NARROW } from "./frame.js";
import { Kit } from "./harness.js";
import { KeyBar } from "./keybar.js";
import { Panel } from "./panel.js";
import { Toast } from "./toast.js";

const ESC = "\u001b";
const keys = [
  { k: "↑↓", label: "move" },
  { k: "space", label: "pick" },
  { k: "⏎", label: "go" },
];

/** The test stdout reports 100 columns; this makes it report something else. */
function setColumns(stdout: unknown, columns: number): void {
  Object.defineProperty(stdout, "columns", { value: columns, configurable: true });
}

describe("KeyBar", () => {
  it("lists keys, unicode and ascii", () => {
    expect(
      render(
        <Kit>
          <KeyBar keys={keys} width={40} />
        </Kit>,
      ).lastFrame(),
    ).toBe("↑↓ move · space pick · ⏎ go");
    expect(
      render(
        <Kit ascii>
          <KeyBar keys={keys} width={40} />
        </Kit>,
      ).lastFrame(),
    ).toBe("Up/Down move - space pick - Enter go");
  });

  it("drops keys that do not fit instead of cutting them", () => {
    const r = render(
      <Kit>
        <KeyBar keys={keys} width={22} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("↑↓ move · space pick");
  });

  it("has no colour codes without colour", () => {
    expect(
      render(
        <Kit colour={false}>
          <KeyBar keys={keys} width={40} />
        </Kit>,
      ).lastFrame(),
    ).not.toContain(ESC);
  });
});

describe("Panel", () => {
  it("draws a rounded box with a title, unicode and ascii", () => {
    const u = render(
      <Kit>
        <Panel title="Hello" width={14}>
          <Text>body</Text>
        </Panel>
      </Kit>,
    );
    expect(u.lastFrame()).toBe(
      ["╭────────────╮", "│ Hello      │", "│ body       │", "╰────────────╯"].join("\n"),
    );
    const a = render(
      <Kit ascii>
        <Panel title="Hello" width={14}>
          <Text>body</Text>
        </Panel>
      </Kit>,
    );
    expect(a.lastFrame()).toBe(
      ["+------------+", "| Hello      |", "| body       |", "+------------+"].join("\n"),
    );
  });

  it("takes an accent without changing the shape", () => {
    const r = render(
      <Kit>
        <Panel accent width={10}>
          <Text>x</Text>
        </Panel>
      </Kit>,
    );
    expect(r.lastFrame()).toBe(["╭────────╮", "│ x      │", "╰────────╯"].join("\n"));
  });

  it("has no colour codes without colour", () => {
    expect(
      render(
        <Kit colour={false}>
          <Panel accent title="T" width={10}>
            <Text>x</Text>
          </Panel>
        </Kit>,
      ).lastFrame(),
    ).not.toContain(ESC);
  });
});

describe("Frame", () => {
  it("centres a column, with title, subtitle and the key bar", () => {
    const r = render(
      <Kit>
        <Frame
          title="Pick your CLIs"
          subtitle="We set up the ones you tick."
          keys={keys}
          width={40}
        >
          <Text>body</Text>
        </Frame>
      </Kit>,
    );
    const lines = (r.lastFrame() ?? "").split("\n");
    // 100 columns, a 40 wide column: 30 blank cells on the left.
    expect(lines[0]).toBe(`${" ".repeat(30)}Pick your CLIs`);
    expect(lines[1]).toBe(`${" ".repeat(30)}We set up the ones you tick.`);
    expect(lines[3]).toBe(`${" ".repeat(30)}body`);
    expect(lines.at(-1)).toBe(`${" ".repeat(30)}↑↓ move · space pick · ⏎ go`);
  });

  it("uses at most 76 columns by default", () => {
    const r = render(
      <Kit>
        <Frame title="T" keys={keys}>
          <Text>body</Text>
        </Frame>
      </Kit>,
    );
    expect((r.lastFrame() ?? "").split("\n")[0]).toBe(`${" ".repeat(12)}T`);
  });

  it("only asks for a wider window below 60 columns, and follows a resize", async () => {
    const r = render(
      <Kit>
        <Frame title="T" keys={keys}>
          <Text>body</Text>
        </Frame>
      </Kit>,
    );
    expect(r.lastFrame()).toContain("body");
    setColumns(r.stdout, 50);
    r.stdout.emit("resize");
    await flush();
    expect(r.lastFrame()).toBe(TOO_NARROW);
    setColumns(r.stdout, 80);
    r.stdout.emit("resize");
    await flush();
    expect(r.lastFrame()).toContain("body");
    expect(r.lastFrame()).not.toContain(TOO_NARROW);
  });

  it("works in ascii", () => {
    const r = render(
      <Kit ascii>
        <Frame title="T" keys={keys} width={40}>
          <Text>body</Text>
        </Frame>
      </Kit>,
    );
    expect(r.lastFrame()).toContain("Up/Down move");
  });

  it("has no colour codes without colour", () => {
    expect(
      render(
        <Kit colour={false}>
          <Frame title="T" subtitle="s" keys={keys}>
            <Text>body</Text>
          </Frame>
        </Kit>,
      ).lastFrame(),
    ).not.toContain(ESC);
  });
});

describe("Toast", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the tone as a glyph, unicode and ascii", () => {
    const tones = ["ok", "warn", "error", "info"] as const;
    expect(
      tones.map((tone) =>
        render(
          <Kit>
            <Toast text="Saved" tone={tone} width={30} />
          </Kit>,
        ).lastFrame(),
      ),
    ).toEqual(["✓ Saved", "! Saved", "✗ Saved", "i Saved"]);
    expect(
      tones.map((tone) =>
        render(
          <Kit ascii>
            <Toast text="Saved" tone={tone} width={30} />
          </Kit>,
        ).lastFrame(),
      ),
    ).toEqual(["+ Saved", "! Saved", "x Saved", "i Saved"]);
  });

  it("is gone after 3 s and leaves its line blank", async () => {
    const onDone = vi.fn();
    const r = render(
      <Kit>
        <Toast text="Saved" tone="ok" width={30} onDone={onDone} />
      </Kit>,
    );
    expect(r.lastFrame()).toBe("✓ Saved");
    await vi.advanceTimersByTimeAsync(2900);
    expect(r.lastFrame()).toBe("✓ Saved");
    expect(onDone).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect((r.lastFrame() ?? "").trim()).toBe("");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("cuts a long text to one line", () => {
    const r = render(
      <Kit>
        <Toast text={"x".repeat(80)} tone="info" width={20} />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    expect(frame.split("\n")).toHaveLength(1);
    expect([...frame]).toHaveLength(20);
  });

  it("restarts when the text changes", async () => {
    const r = render(
      <Kit>
        <Toast text="One" tone="ok" width={30} />
      </Kit>,
    );
    await vi.advanceTimersByTimeAsync(2500);
    r.rerender(
      <Kit>
        <Toast text="Two" tone="ok" width={30} />
      </Kit>,
    );
    await vi.advanceTimersByTimeAsync(2500);
    expect(r.lastFrame()).toBe("✓ Two");
  });

  it("has no colour codes without colour", () => {
    expect(
      render(
        <Kit colour={false}>
          <Toast text="Saved" tone="error" width={30} />
        </Kit>,
      ).lastFrame(),
    ).not.toContain(ESC);
  });
});
