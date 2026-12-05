import { describe, expect, it } from "vitest";
import { tilde } from "./fmt.js";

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
