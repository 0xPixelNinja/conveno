import { describe, expect, it } from "vitest";
import { closest, columns, hang, localStamp, plural, seconds, tilde } from "./fmt.js";

describe("tilde", () => {
  it("shortens the home folder and what is under it", () => {
    expect(tilde("/home/ann", "/home/ann", "linux")).toBe("~");
    expect(tilde("/home/ann/code/api", "/home/ann", "linux")).toBe("~/code/api");
    expect(tilde("C:\\Users\\ann\\code", "C:\\Users\\ann", "win32")).toBe("~\\code");
  });

  it("leaves other folders alone, including ones that only share a prefix", () => {
    expect(tilde("/home/anna", "/home/ann", "linux")).toBe("/home/anna");
    expect(tilde("/srv/app", "/home/ann", "linux")).toBe("/srv/app");
  });

  it("ignores letter case on Windows and macOS (#142)", () => {
    expect(tilde("c:\\users\\Ann", "C:\\Users\\ann", "win32")).toBe("~");
    expect(tilde("c:\\USERS\\ann\\Code", "C:\\Users\\ann", "win32")).toBe("~\\Code");
    expect(tilde("/users/ann/Code", "/Users/ann", "darwin")).toBe("~/Code");
  });

  it("keeps case on Linux, and ignores a trailing separator on the home folder", () => {
    expect(tilde("/home/Ann", "/home/ann", "linux")).toBe("/home/Ann");
    expect(tilde("/home/ann/x", "/home/ann/", "linux")).toBe("~/x");
  });
});

describe("hang", () => {
  it("wraps under the prefix and keeps a long path whole", () => {
    const path = "C:\\Users\\Alexandra.Whitfield\\AppData\\Roaming\\npm\\node_modules\\conveno";
    const out = hang("  fix  ", `Close Codex, then delete ${path} and try again.`, 40);
    const rows = out.split("\n");
    expect(rows[0]?.startsWith("  fix  Close")).toBe(true);
    for (const row of rows.slice(1)) expect(row.startsWith("       ")).toBe(true);
    expect(rows.some((r) => r.trim() === path)).toBe(true);
    expect(rows.filter((r) => r.trim() !== path).every((r) => r.length <= 40)).toBe(true);
  });

  it("leaves the line as it was without a width (not a terminal)", () => {
    expect(hang("  ", "a b c", undefined)).toBe("  a b c");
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
