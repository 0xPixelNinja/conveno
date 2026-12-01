import { describe, expect, it } from "vitest";
import { busPath } from "../kit/index.js";
import { CARD_H, capacityFor, layoutBoard, modeFor, windowStart } from "./layout.js";

describe("modeFor", () => {
  it("is full from 80 columns, compact from 60, tiny below", () => {
    expect(modeFor(120)).toBe("full");
    expect(modeFor(80)).toBe("full");
    expect(modeFor(79)).toBe("compact");
    expect(modeFor(60)).toBe("compact");
    expect(modeFor(59)).toBe("tiny");
  });
});

describe("capacityFor", () => {
  it("shows everything that fits", () => {
    expect(capacityFor("full", 15, true, 3)).toEqual({ shown: 3, indicator: false });
    expect(capacityFor("full", 0, true, 0)).toEqual({ shown: 0, indicator: false });
  });

  it("keeps a row for the more line when it does not fit", () => {
    // 20 rows: 3 cards (15) + the line.
    expect(capacityFor("full", 20, true, 12)).toEqual({ shown: 3, indicator: true });
  });

  it("always shows at least one card", () => {
    expect(capacityFor("full", 3, true, 5)).toEqual({ shown: 1, indicator: true });
  });

  it("gives the stacked lead its own rows in compact", () => {
    // Lead (5) and a wire row (1) first.
    expect(capacityFor("compact", 22, true, 12)).toEqual({ shown: 3, indicator: true });
    expect(capacityFor("compact", 21, false, 3)).toEqual({ shown: 3, indicator: false });
  });
});

describe("windowStart", () => {
  it("moves only as far as it must to keep the selected card in view", () => {
    expect(windowStart(2, 0, 3, 12)).toBe(0);
    expect(windowStart(3, 0, 3, 12)).toBe(1);
    expect(windowStart(1, 5, 3, 12)).toBe(1);
    expect(windowStart(undefined, 20, 3, 12)).toBe(9);
    expect(windowStart(undefined, 0, 5, 3)).toBe(0);
  });
});

const input = { columns: 100, rows: 30, start: 0 };

describe("layoutBoard", () => {
  it("has no wires for no sessions or a lone lead", () => {
    const none = layoutBoard({ ...input, others: 0, hasLead: false });
    expect(none.shown).toBe(0);
    expect(none.bus).toBeUndefined();
    const alone = layoutBoard({ ...input, others: 0, hasLead: true });
    expect(alone.bus).toBeUndefined();
    expect(alone.height).toBe(CARD_H);
  });

  it("joins one other session to the lead with a straight wire", () => {
    const l = layoutBoard({ ...input, others: 1, hasLead: true });
    expect(l.shown).toBe(1);
    expect(l.leadY).toBe(0);
    expect(l.bus?.leftAt).toBe(2);
    expect(l.bus?.branches).toEqual([2]);
  });

  it("centres the lead on three others", () => {
    const l = layoutBoard({ ...input, others: 3, hasLead: true });
    expect(l.shown).toBe(3);
    // 15 rows of cards: the lead's card (5 rows) starts at row 5.
    expect(l.leadY).toBe(5);
    expect(l.bus?.leftAt).toBe(7);
    expect(l.bus?.branches).toEqual([2, 7, 12]);
    expect(l.indicator).toBe(false);
  });

  it("scrolls twelve others and counts the rest", () => {
    const l = layoutBoard({ ...input, rows: 16, others: 12, hasLead: true, start: 4 });
    expect(l.shown).toBe(3);
    expect(l.indicator).toBe(true);
    expect(l.above).toBe(4);
    expect(l.below).toBe(5);
  });

  it("is a plain column without a lead", () => {
    const l = layoutBoard({ ...input, others: 3, hasLead: false });
    expect(l.bus).toBeUndefined();
    expect(l.shown).toBe(3);
    expect(l.height).toBe(15);
  });

  it("stacks the cards in compact, with a short wire down the side", () => {
    const l = layoutBoard({ ...input, columns: 70, rows: 40, others: 2, hasLead: true });
    expect(l.mode).toBe("compact");
    expect(l.gutter).toBe(4);
    expect(l.bus?.topIn).toBe(true);
    expect(l.bus?.branches).toEqual([3, 8]);
    expect(l.height).toBe(CARD_H + 1 + 2 * CARD_H);
  });

  it("never gets wider than 120 columns", () => {
    const l = layoutBoard({ ...input, columns: 200, others: 3, hasLead: true });
    expect(l.cardW * 2 + l.gutter).toBeLessThanOrEqual(118);
  });

  it("gives a path between two cards through the lead's junction", () => {
    const l = layoutBoard({ ...input, others: 3, hasLead: true });
    const bus = l.bus;
    if (!bus) throw new Error("no bus");
    const path = busPath(bus, 0, 2);
    // It leaves card 0 on row 2, goes down the trunk past the lead's row 7 and out on row 12.
    expect(path[0]).toEqual([2, bus.width - 1]);
    expect(path).toContainEqual([7, bus.trunkX]);
    expect(path[path.length - 1]).toEqual([12, bus.width - 1]);
  });
});
