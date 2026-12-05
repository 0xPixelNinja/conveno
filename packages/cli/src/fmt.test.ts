import { describe, expect, it } from "vitest";
import { closest, columns, localStamp, plural, seconds, tilde } from "./fmt.js";

describe("tilde", () => {
  it("shortens exact home, nested paths, and Windows paths without matching prefix siblings", () => {
    expect(tilde("/home/me", "/home/me")).toBe("~");
    expect(tilde("/home/me/projects/app", "/home/me")).toBe("~/projects/app");
    expect(tilde("/home/me2/projects", "/home/me")).toBe("/home/me2/projects");
    expect(tilde("C:\\Users\\me\\docs", "C:\\Users\\me")).toBe("~\\docs");
  });
});

describe("columns", () => {
  it("pads columns to widest visible width, leaves last column unpadded, and ignores ANSI codes", () => {
    const out = columns([
      ["a", "longer", "tail"],
      ["\u001b[32mok\u001b[0m", "x", "end   "],
    ]);
    expect(out).toEqual(["a   longer  tail", "\u001b[32mok\u001b[0m  x       end"]);
  });
});

describe("plural", () => {
  it("handles 0, 1, and 2 with default and custom plural forms", () => {
    expect(plural(0, "item")).toBe("0 items");
    expect(plural(1, "item")).toBe("1 item");
    expect(plural(2, "item")).toBe("2 items");
    expect(plural(0, "entry", "entries")).toBe("0 entries");
    expect(plural(1, "entry", "entries")).toBe("1 entry");
    expect(plural(2, "entry", "entries")).toBe("2 entries");
  });
});

describe("localStamp", () => {
  it("formats a valid date in local time and returns invalid strings unchanged", () => {
    const iso = "2026-11-27T14:02:11Z";
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    expect(localStamp(iso)).toBe(expected);
    expect(localStamp("not-a-date")).toBe("not-a-date");
  });
});

describe("seconds", () => {
  it("formats elapsed seconds and clamps negative ranges to 0.0s", () => {
    const start = new Date("2026-11-27T14:00:00.000Z");
    const end = new Date("2026-11-27T14:00:01.250Z");
    expect(seconds(start, end)).toBe("1.3s");
    expect(seconds(end, start)).toBe("0.0s");
  });
});

describe("closest", () => {
  it("returns the nearest match within two edits, or undefined when too far or empty", () => {
    expect(closest("stats", ["status", "start", "stop"])).toBe("status");
    expect(closest("zzzzzz", ["status", "start", "stop"])).toBeUndefined();
    expect(closest("status", [])).toBeUndefined();
  });
});
