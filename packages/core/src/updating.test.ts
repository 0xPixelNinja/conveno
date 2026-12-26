import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isUpdating, UPDATING_MAX_MS, writeUpdating } from "./updating.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-updating-"));
  file = join(dir, "updating");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("says an update runs while its process lives", () => {
  expect(isUpdating(file)).toBe(false);
  writeUpdating(file);
  expect(isUpdating(file)).toBe(true);
  expect(existsSync(file)).toBe(true);
});

it("ignores and removes the marker of a process that died", () => {
  writeUpdating(file, 1_000, 4321);
  expect(isUpdating(file, 1_000, () => false)).toBe(false);
  expect(existsSync(file)).toBe(false);
});

it("ignores and removes a marker older than 15 minutes, and one dated in the future", () => {
  for (const at of [1_000 - UPDATING_MAX_MS - 1, 1_000 + UPDATING_MAX_MS + 1]) {
    writeUpdating(file, at);
    expect(isUpdating(file, 1_000, () => true)).toBe(false);
    expect(existsSync(file)).toBe(false);
  }
});

it("ignores and removes a marker it cannot read", () => {
  for (const text of ["", "null", "{}", '{"pid":0,"startedAt":1}']) {
    writeFileSync(file, text);
    expect(isUpdating(file, 1, () => true)).toBe(false);
    expect(existsSync(file)).toBe(false);
  }
});
