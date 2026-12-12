import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { restrictToUser } from "@conveno/core";
import { newDeviceId, newSessionId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { RELAY_MIGRATIONS, RelayState } from "./state.js";
import { loadOrCreateIdentity } from "./test-relay.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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

  it.skipIf(process.platform !== "win32")("on Windows, the key file has a user-only ACL", () => {
    const dir = tempDir();
    const key = join(dir, "device-key.json");
    loadOrCreateIdentity(key);
    const acl = execFileSync("icacls", [key], { encoding: "utf8" });
    expect(acl).toContain(userInfo().username);
    expect(acl).not.toMatch(/BUILTIN\\Users|Everyone|Authenticated Users|\(I\)/);
    // The staging folder passes only the user's entry on to what is created in it.
    const staging = execFileSync("icacls", [join(dir, ".key-staging")], { encoding: "utf8" });
    expect(staging).toMatch(/\(OI\)\(CI\)/);
    expect(staging).not.toMatch(/BUILTIN\\Users|Everyone|Authenticated Users/);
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
    const staging = join(dir, ".key-staging");
    const seen: { path: string; keyExists: boolean; staged: string[] }[] = [];
    const restrict = (f: string) =>
      seen.push({ path: f, keyExists: existsSync(key), staged: readdirSync(staging) });
    const dirs: { path: string; staged: string[] }[] = [];
    const restrictDir = (d: string) => dirs.push({ path: d, staged: readdirSync(d) });
    const id = loadOrCreateIdentity(key, { platform: "win32", restrict, restrictDir });
    // The staging directory was made private while still empty, before any key was written in it.
    expect(dirs).toEqual([{ path: staging, staged: [] }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path.startsWith(join(staging, ""))).toBe(true);
    // The ACL was set while the keys were only under the temporary name, in the staging folder.
    expect(seen[0]?.keyExists).toBe(false);
    expect(readdirSync(dir).sort()).toEqual([
      ".key-staging",
      "device-key.json",
      "device-key.json.acl",
    ]);
    expect(readdirSync(staging)).toEqual([".acl"]);
    // Loading again neither rewrites the keys nor runs icacls again.
    expect(loadOrCreateIdentity(key, { platform: "win32", restrict, restrictDir }).deviceId).toBe(
      id.deviceId,
    );
    expect(seen).toHaveLength(1);
    // A second key written later reuses the private folder without another icacls run.
    loadOrCreateIdentity(join(dir, "second.json"), { platform: "win32", restrict, restrictDir });
    expect(dirs).toHaveLength(1);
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
    expect(() =>
      loadOrCreateIdentity(key, { platform: "win32", restrict, restrictDir: () => {} }),
    ).toThrow(/icacls/);
    expect(readdirSync(dir)).toEqual([".key-staging"]);
    expect(readdirSync(join(dir, ".key-staging"))).toEqual([".acl"]);
  });
});

describe("relay state", () => {
  it("creates relay.db only when there is something to keep", () => {
    const path = join(tempDir(), "relay.db");
    const s = new RelayState(path);
    // Reads of a daemon that never used the relay: empty, and no file (no disk syncs at start).
    expect(s.chain()).toBeUndefined();
    expect(s.conflict()).toBeUndefined();
    expect(s.deviceName()).toBeUndefined();
    expect(s.has("x")).toBe(false);
    expect(s.held()).toEqual([]);
    expect(s.heldCount(newDeviceId())).toBe(0);
    expect(s.unalias("x")).toBeUndefined();
    s.pruneSeen(Date.now());
    s.setConflict(undefined);
    expect(existsSync(path)).toBe(false);
    s.setDeviceName("laptop");
    expect(existsSync(path)).toBe(true);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    s.close();
    const again = new RelayState(path);
    expect(again.deviceName()).toBe("laptop");
    again.close();
  });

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

  it("records the migrations on a new relay.db", () => {
    const path = join(tempDir(), "relay.db");
    const st = new RelayState(path);
    expect(st.migrationNames()).toEqual([]);
    st.setDeviceName("laptop");
    expect(st.migrationNames()).toEqual(RELAY_MIGRATIONS.map((m) => m.name));
    st.close();
    const again = new RelayState(path);
    expect(again.migrationNames()).toEqual(RELAY_MIGRATIONS.map((m) => m.name));
    again.close();
  });

  it("takes a relay.db made before migrations as already at 001, keeping its data", () => {
    const path = join(tempDir(), "relay.db");
    const device = newDeviceId();
    const remote = newSessionId();
    // The schema relay.db was created with before it had migrations, as that code ran it.
    const old = new DatabaseSync(path);
    old.exec("PRAGMA journal_mode = WAL");
    old.exec(`
      BEGIN;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS seen_ts ON seen (ts);
      CREATE TABLE IF NOT EXISTS held (
        id TEXT PRIMARY KEY,
        from_device TEXT NOT NULL,
        payload TEXT NOT NULL,
        since INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alias (
        alias TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        remote_id TEXT NOT NULL,
        UNIQUE (device_id, remote_id)
      );
      COMMIT;
    `);
    old.prepare("INSERT INTO kv (key, value) VALUES ('device_name', 'desk')").run();
    old.prepare("INSERT INTO seen (id, ts) VALUES ('e1', ?)").run(Date.now());
    old
      .prepare("INSERT INTO held (id, from_device, payload, since) VALUES ('m1', ?, '{}', 5)")
      .run(device);
    old
      .prepare("INSERT INTO alias (alias, device_id, remote_id) VALUES ('A1', ?, ?)")
      .run(device, remote);
    old.close();

    const st = new RelayState(path);
    expect(st.migrationNames()).toEqual(RELAY_MIGRATIONS.map((m) => m.name));
    expect(st.deviceName()).toBe("desk");
    expect(st.has("e1")).toBe(true);
    expect(st.held()).toEqual([{ id: "m1", from: device, payload: {}, since: 5 }]);
    expect(st.unalias("A1")).toEqual({ device, remote });
    st.close();
  });
});
