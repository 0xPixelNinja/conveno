import { describe, expect, it } from "vitest";
import { SpawnError } from "./command.js";
import { isInside, maxSpawned, resolveSpawnCwd } from "./guards.js";

describe("isInside", () => {
  it("accepts the folder and its children only", () => {
    expect(isInside("/home/u", "/home/u", "linux")).toBe(true);
    expect(isInside("/home/u", "/home/u/a/b", "linux")).toBe(true);
    expect(isInside("/home/u", "/home/user", "linux")).toBe(false);
    expect(isInside("/home/u", "/home/u/../v", "linux")).toBe(false);
    expect(isInside("/home/u", "/etc", "linux")).toBe(false);
  });

  it("ignores case and separators on Windows", () => {
    expect(isInside("C:\\Users\\Ada", "c:/users/ada/proj", "win32")).toBe(true);
    expect(isInside("C:\\Users\\Ada", "D:\\Users\\Ada", "win32")).toBe(false);
  });
});

describe("resolveSpawnCwd", () => {
  const dirs = new Set(["/home/u/p", "/home/u", "/srv/x"]);
  const base = {
    home: "/home/u",
    platform: "linux",
    isDir: (p: string) => dirs.has(p),
    confineToHome: false,
  };

  it("uses the caller's folder when it is inside home", () => {
    expect(resolveSpawnCwd({ ...base, callerCwd: "/home/u/p" })).toBe("/home/u/p");
  });

  it("refuses the caller's folder outside home", () => {
    expect(() => resolveSpawnCwd({ ...base, callerCwd: "/srv/x" })).toThrow(/outside your home/);
    try {
      resolveSpawnCwd({ ...base, callerCwd: "/srv/x" });
    } catch (e) {
      expect((e as { code?: string }).code).toBe("outside-home");
    }
  });

  it("accepts an explicit folder anywhere for a person", () => {
    expect(resolveSpawnCwd({ ...base, callerCwd: "/home/u", cwd: "/srv/x" })).toBe("/srv/x");
  });

  it("resolves a relative --cwd against the caller's folder", () => {
    expect(resolveSpawnCwd({ ...base, callerCwd: "/home/u", cwd: "p" })).toBe("/home/u/p");
  });

  it("keeps an agent's explicit folder inside home", () => {
    expect(() =>
      resolveSpawnCwd({ ...base, callerCwd: "/home/u", cwd: "/srv/x", confineToHome: true }),
    ).toThrow(SpawnError);
    expect(resolveSpawnCwd({ ...base, callerCwd: "/home/u", cwd: "p", confineToHome: true })).toBe(
      "/home/u/p",
    );
  });

  it("refuses a folder that does not exist", () => {
    expect(() => resolveSpawnCwd({ ...base, callerCwd: "/home/u", cwd: "missing" })).toThrow(
      /not a folder/,
    );
  });
});

describe("maxSpawned", () => {
  it("defaults to 8 and reads CONVENO_SPAWN_MAX", () => {
    expect(maxSpawned({})).toBe(8);
    expect(maxSpawned({ CONVENO_SPAWN_MAX: "3" })).toBe(3);
    expect(maxSpawned({ CONVENO_SPAWN_MAX: "0" })).toBe(8);
    expect(maxSpawned({ CONVENO_SPAWN_MAX: "many" })).toBe(8);
  });
});
