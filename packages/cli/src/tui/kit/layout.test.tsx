import { Text } from "ink";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showsWhole } from "./fit-check.js";
import { Kit } from "./harness.js";
import { KeyBar } from "./keybar.js";
import { Panel } from "./panel.js";
import { Toast, toastMs, toastRows } from "./toast.js";

const ESC = "\u001b";
const keys = [
  { k: "↑↓", label: "move" },
  { k: "space", label: "pick" },
  { k: "⏎", label: "go" },
];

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

  it("wraps a long text onto up to three rows instead of cutting it", () => {
    const path = "C:\\Users\\someone\\AppData\\Roaming\\npm";
    const r = render(
      <Kit>
        <Toast text={`Couldn't write to ${path}`} tone="error" width={20} />
      </Kit>,
    );
    const frame = r.lastFrame() ?? "";
    const rows = frame.split("\n");
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(3);
    for (const row of rows) expect([...row].length).toBeLessThanOrEqual(20);
    expect(showsWhole(frame, path)).toBe(true);
    expect(toastRows(`Couldn't write to ${path}`, 20)).toBe(rows.length);
  });

  it("cuts only past three rows", () => {
    const r = render(
      <Kit>
        <Toast text={"word ".repeat(40)} tone="info" width={20} />
      </Kit>,
    );
    const rows = (r.lastFrame() ?? "").split("\n");
    expect(rows).toHaveLength(3);
    expect(rows[2]).toContain("…");
  });

  it("stays longer when it is longer", () => {
    expect(toastMs("Saved.")).toBe(3000);
    expect(toastMs("x".repeat(100))).toBe(6000);
    expect(toastMs("x".repeat(1000))).toBe(10_000);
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
