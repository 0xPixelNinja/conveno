// One small JSON file per spawned session, in `<data dir>/spawn/`. It does two jobs:
//  - the MCP server of a new session finds its record by looking for the record's pid among its
//    own ancestors, and so learns the name to register under and who spawned it. This does not
//    depend on the CLI passing environment variables on to its MCP servers (Codex filters them);
//  - `conveno spawn` counts the records whose process is still alive to enforce the limit.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SpawnRecord {
  name: string;
  cli: string;
  /**
   * Session id of the session that asked for this one, if any. The wire calls it `startedBy`; the
   * file keeps this name so records of helpers that run across an update still parse.
   */
  spawnedBy?: string;
  /** The first task, when the CLI gets it as its first prompt (not as a message). */
  task?: string;
  /** The folder the session was started in. */
  cwd?: string;
  /** The process whose descendants the new session is: the terminal runner, or the ACP host. */
  pid?: number;
  startedAt: string;
  /**
   * A background helper: Conveno drives this session over ACP, `pid` is the `conveno acp-host` process, which registers
   * the session itself. The CLI's own Conveno MCP server then acts as that session (`sessionId`)
   * instead of registering another one.
   */
  acp?: boolean;
  /** The session the ACP host registered, once it has. */
  sessionId?: string;
  /**
   * What runs this ACP helper's server: `path:<bin>`, `npx:<pkg>@<version>` or
   * `override:<command>`.
   */
  adapter?: string;
  /** The ACP server process the host started, so `conveno stop` can end it if the host is gone. */
  agentPid?: number;
}

/** A record with no pid yet counts as running for this long: the terminal is still opening. */
export const PENDING_GRACE_MS = 90_000;

export const spawnDir = (dataDir: string): string => join(dataDir, "spawn");
export const spawnRecordPath = (dataDir: string, name: string): string =>
  join(spawnDir(dataDir), `${name}.json`);

/** The file that asks a helper's host to stop: next to its record, `<name>.stop`. */
export const stopRequestPath = (recordPath: string): string =>
  recordPath.replace(/\.json$/, ".stop");

export function writeSpawnRecord(path: string, rec: SpawnRecord): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
}

export function readSpawnRecord(path: string): SpawnRecord | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v !== "object" || v === null) return undefined;
    const o = v as Record<string, unknown>;
    if (
      typeof o.name !== "string" ||
      typeof o.cli !== "string" ||
      typeof o.startedAt !== "string"
    ) {
      return undefined;
    }
    return {
      name: o.name,
      cli: o.cli,
      startedAt: o.startedAt,
      ...(typeof o.spawnedBy === "string" ? { spawnedBy: o.spawnedBy } : {}),
      ...(typeof o.task === "string" ? { task: o.task } : {}),
      ...(typeof o.cwd === "string" ? { cwd: o.cwd } : {}),
      ...(typeof o.pid === "number" ? { pid: o.pid } : {}),
      ...(o.acp === true ? { acp: true } : {}),
      ...(typeof o.sessionId === "string" ? { sessionId: o.sessionId } : {}),
      ...(typeof o.adapter === "string" ? { adapter: o.adapter } : {}),
      ...(typeof o.agentPid === "number" ? { agentPid: o.agentPid } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Merge fields into a record. Does nothing when the record is gone. */
export function updateSpawnRecord(path: string, patch: Partial<SpawnRecord>): void {
  const rec = readSpawnRecord(path);
  if (rec) writeSpawnRecord(path, { ...rec, ...patch });
}

const recordFiles = (dataDir: string): string[] => {
  try {
    return readdirSync(spawnDir(dataDir))
      .filter((f) => f.endsWith(".json"))
      .map((f) => join(spawnDir(dataDir), f));
  } catch {
    return [];
  }
};

/** The record of the helper whose host registered `sessionId`, whatever its file is named. */
export function spawnRecordOfSession(dataDir: string, sessionId: string): SpawnRecord | undefined {
  for (const path of recordFiles(dataDir)) {
    const rec = readSpawnRecord(path);
    if (rec?.sessionId === sessionId) return rec;
  }
  return undefined;
}

/**
 * Records of spawned sessions that are still running. Records of sessions that ended are deleted
 * as they are found.
 */
export function activeSpawnRecords(
  dataDir: string,
  isAlive: (pid: number) => boolean,
  nowMs: number,
): SpawnRecord[] {
  const active: SpawnRecord[] = [];
  for (const path of recordFiles(dataDir)) {
    const rec = readSpawnRecord(path);
    const started = rec ? Date.parse(rec.startedAt) : Number.NaN;
    const running = rec
      ? rec.pid !== undefined
        ? isAlive(rec.pid)
        : nowMs - started < PENDING_GRACE_MS
      : false;
    if (rec && running) active.push(rec);
    else rmSync(path, { force: true });
  }
  return active;
}

/**
 * The record for the session a CLI is about to register: same CLI, and its pid is one of the
 * MCP server's ancestors (nearest first).
 */
export function claimSpawnRecord(
  dataDir: string,
  cli: string,
  ancestorPids: readonly number[],
): SpawnRecord | undefined {
  for (const path of recordFiles(dataDir)) {
    const rec = readSpawnRecord(path);
    if (rec?.cli === cli && rec.pid !== undefined && ancestorPids.includes(rec.pid)) return rec;
  }
  return undefined;
}
