import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { Bus, type BusGeometry, busCells, busPath } from "./bus.js";
import { Kit } from "./harness.js";

const wide: BusGeometry = {
  width: 7,
  height: 7,
  trunkX: 3,
  top: 1,
  bottom: 5,
  leftAt: 3,
  branches: [1, 5],
};
const stacked: BusGeometry = {
  width: 4,
  height: 4,
  trunkX: 1,
  top: 0,
  bottom: 3,
  topIn: true,
  branches: [1, 3],
};

const text = (rows: string[][]): string => rows.map((r) => r.join("")).join("\n");

describe("busCells", () => {
  it("joins the lead and two branches with a trunk", () => {
    expect(text(busCells(wide, false))).toBe(
      ["       ", "   ╭───", "   │   ", "───┤   ", "   │   ", "   ╰───", "       "].join("\n"),
    );
  });

  it("uses T joins where a wire meets the middle of the trunk", () => {
    const g: BusGeometry = { ...wide, branches: [1, 3, 5] };
    expect(text(busCells(g, false))).toContain("───┼───");
  });

  it("hangs the trunk from the lead above it in a stacked layout", () => {
    expect(text(busCells(stacked, false))).toBe([" │  ", " ├──", " │  ", " ╰──"].join("\n"));
  });

  it("has a plain twin", () => {
    expect(text(busCells(wide, true))).toBe(
      ["       ", "   +---", "   |   ", "---+   ", "   |   ", "   +---", "       "].join("\n"),
    );
  });
});

describe("busPath", () => {
  it("runs from the lead out to a branch", () => {
    const p = busPath(wide, "lead", 1);
    expect(p[0]).toEqual([3, 0]);
    expect(p).toContainEqual([3, 3]);
    expect(p[p.length - 1]).toEqual([5, 6]);
    // Every step moves one cell.
    for (let i = 1; i < p.length; i++) {
      const [a, b] = [p[i - 1] as number[], p[i] as number[]];
      expect(
        Math.abs((a[0] as number) - (b[0] as number)) +
          Math.abs((a[1] as number) - (b[1] as number)),
      ).toBe(1);
    }
  });

  it("goes the other way for the other direction", () => {
    expect(busPath(wide, 1, "lead")).toEqual([...busPath(wide, "lead", 1)].reverse());
  });

  it("goes through the lead's row between two branches", () => {
    const p = busPath(wide, 0, 1);
    expect(p).toContainEqual([3, 3]);
    expect(p[0]).toEqual([1, 6]);
    expect(p[p.length - 1]).toEqual([5, 6]);
  });

  it("starts at the top of the trunk when the lead is above", () => {
    const p = busPath(stacked, "lead", 0);
    expect(p[0]).toEqual([0, 1]);
    expect(p[p.length - 1]).toEqual([1, 3]);
  });

  it("is empty for the same node or one that is not there", () => {
    expect(busPath(wide, 0, 0)).toEqual([]);
    expect(busPath(wide, 0, 9)).toEqual([]);
  });
});

describe("Bus", () => {
  it("draws the point on its cell", () => {
    const frame = render(
      <Kit>
        <Bus {...wide} dot={[3, 1]} />
      </Kit>,
    ).lastFrame();
    expect(frame?.split("\n")[3]).toBe("─●─┤");
  });

  it("draws the point as * in ASCII", () => {
    const frame = render(
      <Kit ascii>
        <Bus {...wide} dot={[3, 1]} />
      </Kit>,
    ).lastFrame();
    expect(frame?.split("\n")[3]).toBe("-*-+");
  });
});
