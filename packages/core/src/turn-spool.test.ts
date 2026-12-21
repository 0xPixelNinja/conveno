import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FINAL_TEXT_MAX_CHARS } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  spoolTurnEnd,
  TURN_SPOOL_MAX_AGE_MS,
  TURN_SPOOL_MAX_FILES,
  turnSpoolDir,
} from "./turn-spool.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const note = { nativeId: "conv", outcome: "completed" as const, finalText: "ok" };

describe("spoolTurnEnd", () => {
  it("removes turn ends too old to replay, and the oldest past the cap, while no daemon takes them", () => {
    const data = mkdtempSync(join(tmpdir(), "conveno-spool-"));
    dirs.push(data);
    const dir = turnSpoolDir(data);
    mkdirSync(dir, { recursive: true });
    const now = 10_000_000_000;
    writeFileSync(join(dir, `${now - TURN_SPOOL_MAX_AGE_MS - 1}-aaaaaaaa.json`), "{}");
    for (let i = 0; i < TURN_SPOOL_MAX_FILES + 5; i++) {
      writeFileSync(join(dir, `${now - 1000 + i}-${String(i).padStart(8, "0")}.json`), "{}");
    }
    const file = spoolTurnEnd(data, "claude", note, now);
    const left = readdirSync(dir).sort();
    expect(left).toHaveLength(TURN_SPOOL_MAX_FILES);
    expect(left).not.toContain(`${now - TURN_SPOOL_MAX_AGE_MS - 1}-aaaaaaaa.json`);
    expect(left).not.toContain(`${now - 1000}-00000000.json`);
    expect(left.some((n) => file?.endsWith(n))).toBe(true);
  });

  it("cuts a long final text without splitting an emoji", () => {
    const data = mkdtempSync(join(tmpdir(), "conveno-spool-"));
    dirs.push(data);
    const text = `${"a".repeat(FINAL_TEXT_MAX_CHARS - 1)}😀tail`;
    const file = spoolTurnEnd(data, "claude", { ...note, finalText: text });
    const saved = JSON.parse(readFileSync(file as string, "utf8")) as { finalText: string };
    expect(saved.finalText).toBe("a".repeat(FINAL_TEXT_MAX_CHARS - 1));
  });
});
