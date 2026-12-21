import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CliKind,
  clipUnits,
  FINAL_TEXT_MAX_CHARS,
  NATIVE_ID_MAX,
  TurnOutcome,
} from "@conveno/protocol";
import { z } from "zod";

/** Folder under the data dir that holds turn ends the daemon has not confirmed yet. */
export const TURN_SPOOL_FOLDER = "turn-spool";

/**
 * A turn end older than this is dropped instead of replayed: a result that late would be taken for
 * the answer to a newer task. Long enough for a frozen or restarting daemon.
 */
export const TURN_SPOOL_MAX_AGE_MS = 15 * 60_000;

/** What an adapter reads off its CLI's end-of-turn hook, to keep until the daemon has it. */
export interface TurnEndNote {
  /** The CLI's own conversation id (the one the session row holds as `nativeId`). */
  nativeId: string;
  outcome: z.infer<typeof TurnOutcome>;
  finalText?: string | undefined;
  nativeTurnId?: string | undefined;
  /** The person interrupted the turn (`turn.end`'s `interrupted`). */
  interrupted?: boolean | undefined;
}

const SpooledTurnEnd = z.object({
  v: z.literal(1),
  cli: z.string().min(1).max(32),
  nativeId: z.string().min(1).max(NATIVE_ID_MAX),
  outcome: TurnOutcome,
  finalText: z.string().max(FINAL_TEXT_MAX_CHARS).optional(),
  nativeTurnId: z.string().min(1).max(NATIVE_ID_MAX).optional(),
  interrupted: z.boolean().optional(),
  /** Epoch ms when the CLI said the turn ended. */
  at: z.number().int().nonnegative(),
});
export type SpooledTurnEnd = z.infer<typeof SpooledTurnEnd>;

export const turnSpoolDir = (dataDir: string): string => join(dataDir, TURN_SPOOL_FOLDER);

/** Most turn ends the spool keeps: with no daemon running nothing takes them. */
export const TURN_SPOOL_MAX_FILES = 200;

/**
 * Keeps a turn end on disk before the hook talks to the daemon, so a daemon that is frozen,
 * restarting or slower than the hook's budget does not lose the result. Returns the file, which the
 * hook removes once the daemon has taken the end (or the daemon does, named in `turn.end`). Files
 * too old to replay, and the oldest past `TURN_SPOOL_MAX_FILES`, are removed here too, so the
 * spool stays small while no daemon runs. Never throws: no spool is the old behaviour.
 */
export function spoolTurnEnd(
  dataDir: string,
  cli: CliKind,
  note: TurnEndNote,
  now = Date.now(),
): string | undefined {
  try {
    const dir = turnSpoolDir(dataDir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const entry: SpooledTurnEnd = {
      v: 1,
      cli,
      nativeId: note.nativeId.slice(0, NATIVE_ID_MAX),
      outcome: note.outcome,
      ...(typeof note.finalText === "string" && note.finalText.trim() !== ""
        ? { finalText: clipUnits(note.finalText, FINAL_TEXT_MAX_CHARS) }
        : {}),
      ...(typeof note.nativeTurnId === "string" &&
      note.nativeTurnId !== "" &&
      note.nativeTurnId.length <= NATIVE_ID_MAX
        ? { nativeTurnId: note.nativeTurnId }
        : {}),
      ...(note.interrupted === true ? { interrupted: true } : {}),
      at: now,
    };
    pruneSpool(dir, now);
    const file = join(dir, `${now}-${randomBytes(4).toString("hex")}.json`);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(entry), { mode: 0o600 });
    renameSync(tmp, file);
    return file;
  } catch {
    return undefined;
  }
}

/**
 * Removes spool files older than `TURN_SPOOL_MAX_AGE_MS` (by the time in their name), and the
 * oldest past `TURN_SPOOL_MAX_FILES - 1`, to leave room for one more. Never throws.
 */
function pruneSpool(dir: string, now: number): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const files = names
    .map((name) => ({ name, at: Number(/^(\d+)-/.exec(name)?.[1] ?? Number.NaN) }))
    .sort((a, b) => (a.at || 0) - (b.at || 0));
  const over = files.length - (TURN_SPOOL_MAX_FILES - 1);
  files.forEach((f, i) => {
    const stale = !Number.isFinite(f.at) || now - f.at > TURN_SPOOL_MAX_AGE_MS;
    if (stale || i < over) dropTurnEnd(join(dir, f.name));
  });
}

/** Removes a spool file. Never throws. */
export function dropTurnEnd(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // ignore
  }
}

/**
 * The turn ends waiting in the spool, oldest first. Files that cannot be read, or are older than
 * `TURN_SPOOL_MAX_AGE_MS`, are removed.
 */
export function pendingTurnEnds(
  dataDir: string,
  now = Date.now(),
): { file: string; entry: SpooledTurnEnd }[] {
  const dir = turnSpoolDir(dataDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: { file: string; entry: SpooledTurnEnd }[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = join(dir, name);
    try {
      const parsed = SpooledTurnEnd.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (!parsed.success || now - parsed.data.at > TURN_SPOOL_MAX_AGE_MS) {
        dropTurnEnd(file);
        continue;
      }
      out.push({ file, entry: parsed.data });
    } catch {
      dropTurnEnd(file);
    }
  }
  return out.sort((a, b) => a.entry.at - b.entry.at);
}
