import { describe, expect, it } from "vitest";
import { hang, tilde } from "./fmt.js";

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
