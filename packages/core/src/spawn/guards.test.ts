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

  it("ignores case on macOS but not on Linux", () => {
    expect(isInside("/Users/Ada", "/users/ada/proj", "darwin")).toBe(true);
    expect(isInside("/Users/Ada", "/users/ada/proj", "linux")).toBe(false);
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

  it("allows the caller's folder when a connected session is open there", () => {
    expect(resolveSpawnCwd({ ...base, callerCwd: "/srv/x", openFolders: ["/srv/x"] })).toBe(
      "/srv/x",
    );
  });

  it("allows a folder inside an open session's folder, for an agent too", () => {
    const d = new Set(["/srv/x/sub"]);
    const i = { ...base, isDir: (p: string) => d.has(p), openFolders: ["/srv/x"] };
    expect(resolveSpawnCwd({ ...i, callerCwd: "/srv/x", cwd: "sub", confineToHome: true })).toBe(
      "/srv/x/sub",
    );
    expect(() =>
      resolveSpawnCwd({ ...i, callerCwd: "/srv/x", cwd: "/etc", confineToHome: true }),
    ).toThrow(/outside your home/);
    expect(() => resolveSpawnCwd({ ...i, callerCwd: "/srv/xy", openFolders: ["/srv/x"] })).toThrow(
      SpawnError,
    );
  });

  it("tells a person what is allowed and what to do", () => {
    try {
      resolveSpawnCwd({ ...base, callerCwd: "/etc" });
      expect.unreachable();
    } catch (e) {
      const err = e as SpawnError;
      expect(err.fix).toMatch(
        /home folder, or in a folder where a tool connected to Conveno is open/,
      );
      expect(err.fix).toMatch(/open a tool in that folder first/);
    }
  });

  it("matches Windows drive letters and case, and refuses C:\\Windows", () => {
    const w = {
      home: "C:\\Users\\Ada",
      platform: "win32",
      isDir: () => true,
      confineToHome: true,
      openFolders: ["c:\\conveno\\test\\proj"],
    };
    expect(resolveSpawnCwd({ ...w, callerCwd: "C:\\Conveno\\Test\\Proj" })).toBe(
      "C:\\Conveno\\Test\\Proj",
    );
    expect(resolveSpawnCwd({ ...w, callerCwd: "C:\\Conveno\\Test\\Proj", cwd: "src" })).toBe(
      "C:\\Conveno\\Test\\Proj\\src",
    );
    expect(() => resolveSpawnCwd({ ...w, callerCwd: "D:\\conveno\\test\\proj" })).toThrow(
      /outside your home/,
    );
    expect(() => resolveSpawnCwd({ ...w, callerCwd: "C:\\Windows" })).toThrow(/outside your home/);
  });

  it("matches macOS paths that differ in case", () => {
    const m = { home: "/Users/ada", platform: "darwin", isDir: () => true, confineToHome: false };
    expect(resolveSpawnCwd({ ...m, callerCwd: "/USERS/Ada/work" })).toBe("/USERS/Ada/work");
    expect(
      resolveSpawnCwd({ ...m, callerCwd: "/Volumes/Data/Proj", openFolders: ["/volumes/data"] }),
    ).toBe("/Volumes/Data/Proj");
  });

  it("follows links and junctions to the real folder", () => {
    const realpath = (p: string): string =>
      p === "/srv/link" ? "/data/real" : p === "/srv/link/sub" ? "/data/real/sub" : p;
    const l = { ...base, isDir: () => true };
    // The session is open in the real folder; the caller reaches it through a link.
    expect(
      resolveSpawnCwd({ ...l, callerCwd: "/srv/link/sub", openFolders: ["/data/real"], realpath }),
    ).toBe("/srv/link/sub");
    // Without an open session behind the link, it is refused.
    expect(() => resolveSpawnCwd({ ...l, callerCwd: "/srv/link/sub", realpath })).toThrow(
      SpawnError,
    );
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
