import { describe, expect, it } from "vitest";
import { samePath } from "./server/sessions.js";

describe("samePath", () => {
  it("tells case apart only on Linux, and ignores a trailing slash", () => {
    expect(samePath("/Users/me/Proj", "/users/me/proj/", "darwin")).toBe(true);
    expect(samePath("C:\\Proj", "c:/proj", "win32")).toBe(true);
    expect(samePath("/home/me/Proj", "/home/me/proj", "linux")).toBe(false);
    expect(samePath("/home/me/proj/", "/home/me/proj", "linux")).toBe(true);
  });
});
