import { describe, expect, it } from "vitest";
import { homePath, relCompact, shortPath } from "./ui.js";

describe("homePath", () => {
  it("shows the home folder as ~ on POSIX", () => {
    expect(homePath("/home/me/code/api", "/home/me")).toBe("~/code/api");
    expect(homePath("/home/me", "/home/me")).toBe("~");
    expect(homePath("/home/mel/code", "/home/me")).toBe("~/code");
    expect(homePath("/srv/app", "/home/me")).toBe("/srv/app");
  });

  it("knows other machines' homes, Windows too, in any case, keeping separators", () => {
    expect(homePath("C:\\Users\\me\\code\\api", "/home/dev")).toBe("~\\code\\api");
    expect(homePath("C:/Users/me/code", "/home/dev")).toBe("~/code");
    expect(homePath("c:/users/Me/code", "/home/dev")).toBe("~/code");
    expect(homePath("D:\\Users\\Me", "/home/dev")).toBe("~");
    expect(homePath("C:/Projects/NOV-2026/x", "/home/dev")).toBe("C:/Projects/NOV-2026/x");
  });

  it("matches this machine's home case-insensitively on Windows", () => {
    expect(homePath("c:\\users\\me\\x", "C:\\Users\\me")).toBe("~\\x");
  });
});

describe("shortPath", () => {
  it("returns the path when it fits", () => {
    expect(shortPath("/home/me/code", 20, false, "/home/me")).toBe("~/code");
    expect(shortPath("C:/Projects/win", 15, false, "/h")).toBe("C:/Projects/win");
  });

  it("cuts from the left and keeps the end (POSIX)", () => {
    expect(shortPath("/srv/apps/shop/packages/api", 16, false, "/h")).toBe("…/packages/api");
    expect(shortPath("/srv/apps/shop/packages/api", 12, false, "/h")).toBe("…/api");
  });

  it("cuts Windows paths with their own separators", () => {
    expect(shortPath("C:/Projects/NOV-2026/win-trouble", 24, false, "/h")).toBe(
      "…/NOV-2026/win-trouble",
    );
    expect(
      shortPath(
        "C:\\Users\\me\\code\\some-very-long-repository-name\\packages\\api",
        20,
        false,
        "/h",
      ),
    ).toBe("…\\packages\\api");
    expect(shortPath("C:\\Users\\me\\code\\repo", 40, false, "/h")).toBe("~\\code\\repo");
  });

  it("never exceeds the width", () => {
    for (const w of [1, 2, 3, 5, 9, 14, 30]) {
      const out = shortPath("C:/Projects/NOV-2026/extremely-long-folder-name", w, false, "/h");
      expect([...out].length).toBeLessThanOrEqual(w);
    }
    expect(shortPath("/a/extremely-long-folder-name", 8, false, "/h")).toBe("…er-name");
  });

  it("uses dots in ascii mode", () => {
    expect(shortPath("/srv/apps/shop/packages/api", 16, true, "/h")).toBe(".../packages/api");
  });
});

describe("relCompact", () => {
  const now = Date.parse("2026-11-27T14:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("is short", () => {
    expect(relCompact(ago(5_000), now)).toBe("now");
    expect(relCompact(ago(3 * 60_000), now)).toBe("3m");
    expect(relCompact(ago(2 * 3_600_000), now)).toBe("2h");
    expect(relCompact(ago(4 * 86_400_000), now)).toBe("4d");
    expect(relCompact(ago(23 * 3_600_000), now)).toBe("23h");
  });
});
