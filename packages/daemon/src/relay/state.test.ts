import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { newDeviceId, newSessionId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { loadOrCreateIdentity, RelayState, restrictToUser, userOnlyAclPlan } from "./state.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "conveno-relay-state-"));
  dirs.push(d);
  return d;
};

describe("relay files are private to the user", () => {
  it.skipIf(process.platform === "win32")("the database, its WAL and its shm are 0600", () => {
    const dir = tempDir();
    const path = join(dir, "relay.db");
    const st = new RelayState(path);
    st.setDeviceName("laptop");
    for (const f of [path, `${path}-wal`, `${path}-shm`]) {
      expect(existsSync(f)).toBe(true);
      expect(statSync(f).mode & 0o777).toBe(0o600);
    }
    st.close();
  });

  it("plans icacls from System32 with inheritance removed and only the user granted", () => {
    const env = { SystemRoot: "C:\\Windows", USERDOMAIN: "BOX", PATH: "C:\\evil" };
    const isFile = (p: string) => p === "C:\\Windows\\System32\\icacls.exe";
    expect(userOnlyAclPlan("C:\\Users\\me\\key.json", env, "me", isFile)).toEqual({
      file: "C:\\Windows\\System32\\icacls.exe",
      args: ["C:\\Users\\me\\key.json", "/inheritance:r", "/grant:r", "BOX\\me:F"],
    });
    expect(userOnlyAclPlan("k", { SystemRoot: "D:\\Win" }, "me", isFile).args[3]).toBe("me:F");
  });

  it.skipIf(process.platform !== "win32")("on Windows, the key file has a user-only ACL", () => {
    const dir = tempDir();
    const key = join(dir, "device-key.json");
    loadOrCreateIdentity(key);
    const acl = execFileSync("icacls", [key], { encoding: "utf8" });
    expect(acl).toContain(userInfo().username);
    expect(acl).not.toMatch(/BUILTIN\\Users|Everyone|Authenticated Users|\(I\)/);
    const other = join(dir, "other.txt");
    writeFileSync(other, "x");
    restrictToUser(other);
    expect(execFileSync("icacls", [other], { encoding: "utf8" })).not.toMatch(/\(I\)/);
  });
});

describe("the key file is restricted before it holds keys under its name", () => {
  it("writes a temporary file, restricts it, then renames it into place", () => {
    const dir = tempDir();
    const key = join(dir, "device-key.json");
    const seen: { path: string; keyExists: boolean }[] = [];
    const restrict = (f: string) => seen.push({ path: f, keyExists: existsSync(key) });
    const id = loadOrCreateIdentity(key, { platform: "win32", restrict });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).not.toBe(key);
    expect(seen[0]?.path.startsWith(`${key}.`)).toBe(true);
    // The ACL was set while the keys were only under the temporary name.
    expect(seen[0]?.keyExists).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(["device-key.json", "device-key.json.acl"]);
    // Loading again neither rewrites the keys nor runs icacls again.
    expect(loadOrCreateIdentity(key, { platform: "win32", restrict }).deviceId).toBe(id.deviceId);
    expect(seen).toHaveLength(1);
  });

  it("upgrades a key file from before the ACL once, and records it", () => {
    const dir = tempDir();
    const key = join(dir, "device-key.json");
    loadOrCreateIdentity(key, { platform: "linux", restrict: () => {} });
    expect(existsSync(`${key}.acl`)).toBe(false);
    const seen: string[] = [];
    const restrict = (f: string) => seen.push(f);
    loadOrCreateIdentity(key, { platform: "win32", restrict });
    loadOrCreateIdentity(key, { platform: "win32", restrict });
    expect(seen).toEqual([key]);
    expect(existsSync(`${key}.acl`)).toBe(true);
  });

  it("leaves no key file behind when restricting fails", () => {
    const dir = tempDir();
    const key = join(dir, "device-key.json");
    const restrict = () => {
      throw new Error("icacls failed");
    };
    expect(() => loadOrCreateIdentity(key, { platform: "win32", restrict })).toThrow(/icacls/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("relay state", () => {
  it("keeps held messages and session aliases across a restart", () => {
    const path = join(tempDir(), "relay.db");
    const device = newDeviceId();
    const remote = newSessionId();
    let st = new RelayState(path);
    st.hold("m1", device, { type: "message" }, 5);
    const alias = st.alias(device, remote);
    expect(alias).not.toBe(remote);
    st.close();
    st = new RelayState(path);
    expect(st.heldCount(device)).toBe(1);
    expect(st.held(device)).toEqual([
      { id: "m1", from: device, payload: { type: "message" }, since: 5 },
    ]);
    expect(st.alias(device, remote)).toBe(alias);
    expect(st.unalias(alias)).toEqual({ device, remote });
    st.unhold("m1");
    expect(st.held()).toEqual([]);
    st.close();
  });
});
