import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  activeSpawnRecords,
  claimSpawnRecord,
  readSpawnRecord,
  type SpawnRecord,
  spawnDir,
  spawnRecordPath,
  stopRequestPath,
  updateSpawnRecord,
  writeSpawnRecord,
} from "./registry.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-reg-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rec = (name: string, over: Partial<SpawnRecord> = {}): SpawnRecord => ({
  name,
  cli: "claude",
  startedAt: new Date(1_000_000).toISOString(),
  ...over,
});
const put = (r: SpawnRecord): string => {
  const p = spawnRecordPath(dir, r.name);
  writeSpawnRecord(p, r);
  return p;
};

describe("spawn records", () => {
  it("round-trips and merges fields", () => {
    const p = put(rec("a", { spawnedBy: "S1" }));
    updateSpawnRecord(p, { pid: 77 });
    expect(readSpawnRecord(p)).toEqual(rec("a", { spawnedBy: "S1", pid: 77 }));
  });

  it("ignores a file that is not a record, and updating a missing record does nothing", () => {
    const p = join(spawnDir(dir), "junk.json");
    writeSpawnRecord(spawnRecordPath(dir, "x"), rec("x"));
    writeFileSync(p, "{not json");
    expect(readSpawnRecord(p)).toBeUndefined();
    updateSpawnRecord(join(spawnDir(dir), "nope.json"), { pid: 1 });
    expect(existsSync(join(spawnDir(dir), "nope.json"))).toBe(false);
  });

  it("counts records whose process is alive, or that are still starting, and deletes the rest", () => {
    const now = 1_000_000 + 10_000;
    const live = put(rec("live", { pid: 11 }));
    const dead = put(rec("dead", { pid: 22 }));
    const starting = put(rec("starting"));
    const stale = put(rec("stale", { startedAt: new Date(1_000_000 - 200_000).toISOString() }));
    const active = activeSpawnRecords(dir, (pid) => pid === 11, now).map((r) => r.name);
    expect(active.sort()).toEqual(["live", "starting"]);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(starting)).toBe(true);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(stale)).toBe(false);
  });

  it("reports nothing when there is no spawn folder yet", () => {
    expect(activeSpawnRecords(join(dir, "missing"), () => true, 0)).toEqual([]);
  });
});

describe("stopRequestPath", () => {
  it("sits next to the record, as <name>.stop", () => {
    expect(stopRequestPath(spawnRecordPath("/d", "agy-1"))).toBe(join("/d", "spawn", "agy-1.stop"));
  });
});

describe("claimSpawnRecord", () => {
  it("matches the record whose pid is an ancestor, for the same CLI", () => {
    put(rec("one", { pid: 100 }));
    put(rec("two", { pid: 200 }));
    put(rec("other-cli", { pid: 300, cli: "codex" }));
    expect(claimSpawnRecord(dir, "claude", [999, 200, 1])?.name).toBe("two");
    expect(claimSpawnRecord(dir, "claude", [300])).toBeUndefined();
    expect(claimSpawnRecord(dir, "claude", [5, 6])).toBeUndefined();
  });

  it("does not match a record that has no pid yet", () => {
    put(rec("early"));
    expect(claimSpawnRecord(dir, "claude", [1, 2, 3])).toBeUndefined();
  });
});
