import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  restrictToUser,
  userOnlyAclPlan,
  writePrivateFile,
  writePrivateFileSync,
} from "./private-file.js";
import type { SpawnPlan } from "./win-spawn.js";

const dirs: string[] = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "conveno-private-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("userOnlyAclPlan", () => {
  it("plans icacls from System32 with inheritance removed and only the user granted", () => {
    const env = { SystemRoot: "C:\\Windows", USERDOMAIN: "BOX", PATH: "C:\\evil" };
    const isFile = (p: string) => p === "C:\\Windows\\System32\\icacls.exe";
    expect(userOnlyAclPlan("C:\\Users\\me\\key.json", env, "me", isFile)).toEqual({
      file: "C:\\Windows\\System32\\icacls.exe",
      args: ["C:\\Users\\me\\key.json", "/inheritance:r", "/grant:r", "BOX\\me:F"],
    });
    expect(userOnlyAclPlan("k", { SystemRoot: "D:\\Win" }, "me", isFile).args[3]).toBe("me:F");
    expect(userOnlyAclPlan("d", { SystemRoot: "D:\\Win" }, "me", isFile, true).args[3]).toBe(
      "me:(OI)(CI)F",
    );
  });
});

describe("restrictToUser", () => {
  it("runs icacls on Windows instead of chmod", () => {
    const plans: SpawnPlan[] = [];
    restrictToUser(
      "C:\\data\\account.json",
      "win32",
      false,
      (p) => plans.push(p),
      () => undefined,
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]?.file.toLowerCase()).toMatch(/system32[\\/]icacls\.exe$/);
    expect(plans[0]?.args.slice(0, 3)).toEqual([
      "C:\\data\\account.json",
      "/inheritance:r",
      "/grant:r",
    ]);
    expect(plans[0]?.args[3]).toContain(`${userInfo().username}:F`);
  });

  it("grants by SID, not by USERDOMAIN, when the SID is known", () => {
    const plans: SpawnPlan[] = [];
    restrictToUser(
      "k",
      "win32",
      false,
      (p) => plans.push(p),
      () => "S-1-5-21-1-2-3-1001",
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]?.args[3]).toBe("*S-1-5-21-1-2-3-1001:F");
  });

  it("falls back to the user name, then to the inherited ACL, instead of failing", () => {
    const grants: string[] = [];
    const fail = (p: SpawnPlan) => {
      grants.push(p.args[3] as string);
      throw new Error("icacls failed");
    };
    expect(() => restrictToUser("k", "win32", false, fail, () => "S-1-5-21-9")).not.toThrow();
    expect(grants).toEqual(["*S-1-5-21-9:F", `${userInfo().username}:F`]);
  });

  it.skipIf(process.platform === "win32")("sets mode 0600 on POSIX and runs nothing", () => {
    const f = join(tempDir(), "x");
    writeFileSync(f, "x", { mode: 0o644 });
    restrictToUser(f, "linux", false, () => {
      throw new Error("no icacls on POSIX");
    });
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});

describe("writePrivateFile", () => {
  it.skipIf(process.platform === "win32")("writes the file with mode 0600 on POSIX", async () => {
    const dir = tempDir();
    const f = join(dir, "sub", "account.json");
    await writePrivateFile(f, "secret\n");
    expect(readFileSync(f, "utf8")).toBe("secret\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    writePrivateFileSync(f, "again\n");
    expect(readFileSync(f, "utf8")).toBe("again\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, "sub"))).toEqual(["account.json"]);
  });

  for (const [name, write] of [
    ["async", writePrivateFile],
    ["sync", writePrivateFileSync],
  ] as const) {
    it(`on Windows restricts the temporary file while it is still empty (${name})`, async () => {
      const dir = tempDir();
      const f = join(dir, "account.json");
      writeFileSync(f, "old\n");
      const seen: { path: string; content: string; target: string }[] = [];
      const restrict = (p: string) =>
        seen.push({
          path: p,
          content: readFileSync(p, "utf8"),
          target: readFileSync(f, "utf8"),
        });
      await write(f, "secret\n", { platform: "win32", restrict });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).not.toBe(f);
      expect(seen[0]?.content).toBe("");
      expect(seen[0]?.target).toBe("old\n");
      expect(readFileSync(f, "utf8")).toBe("secret\n");
      expect(readdirSync(dir)).toEqual(["account.json"]);
    });
  }

  it("removes the temporary file when restricting fails", async () => {
    const dir = tempDir();
    const f = join(dir, "account.json");
    const restrict = () => {
      throw new Error("icacls failed");
    };
    await expect(writePrivateFile(f, "secret", { platform: "win32", restrict })).rejects.toThrow(
      "icacls failed",
    );
    expect(readdirSync(dir)).toEqual([]);
  });
});
