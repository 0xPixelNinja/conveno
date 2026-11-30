import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dropFromList,
  editJson,
  type JsonEdit,
  loadJson,
  putInList,
  sameJson,
} from "./json-file.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-json-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function edit(text: string | null, edits: JsonEdit[]): Promise<string> {
  const path = join(dir, "f.json");
  if (text !== null) await writeFile(path, text);
  const file = await loadJson(join(dir, text === null ? "missing.json" : "f.json"));
  return editJson(file, edits);
}

describe("loadJson", () => {
  it("gives {} for a missing or blank file", async () => {
    expect((await loadJson(join(dir, "none.json"))).raw).toBeNull();
    await writeFile(join(dir, "b.json"), "  \n");
    expect((await loadJson(join(dir, "b.json"))).value).toEqual({});
  });

  it("reads comments and trailing commas", async () => {
    await writeFile(join(dir, "c.json"), '{\n // c\n "a": [1,],\n}\n');
    expect((await loadJson(join(dir, "c.json"))).value).toEqual({ a: [1] });
  });

  it("names the file for invalid JSON and non-objects", async () => {
    await writeFile(join(dir, "bad.json"), "{ oops }");
    await expect(loadJson(join(dir, "bad.json"))).rejects.toThrow(/bad\.json is not valid JSON/);
    await writeFile(join(dir, "arr.json"), "[]");
    await expect(loadJson(join(dir, "arr.json"))).rejects.toThrow(/must contain a JSON object/);
  });
});

describe("editJson", () => {
  it("creates a file from nothing", async () => {
    expect(JSON.parse(await edit(null, [{ path: ["a", "b"], value: 1 }]))).toEqual({ a: { b: 1 } });
  });

  it("adds a key in the layout of its neighbour and leaves siblings alone", async () => {
    const text = '{\r\n\t"x": { "k": 1 },\r\n\t"y": 2\r\n}\r\n';
    const out = await edit(text, [{ path: ["z"], value: { n: [1] } }]);
    expect(out.startsWith('{\r\n\t"x": { "k": 1 },\r\n\t"y": 2,\r\n\t"z": {')).toBe(true);
    expect(JSON.parse(out).z).toEqual({ n: [1] });
  });

  it("replaces a value and removes a key, restoring the original bytes", async () => {
    const text = '{\n  // keep\n  "a": 1,\n  "b": [1, 2]\n}\n';
    const added = await edit(text, [{ path: ["c"], value: true }]);
    const back = await edit(added, [{ path: ["c"], value: undefined }]);
    expect(back).toBe(text);
    expect(await edit(text, [{ path: ["a"], value: 9 }])).toBe(text.replace('"a": 1', '"a": 9'));
  });

  it("appends to and removes from arrays without touching other items", async () => {
    const text = '{"l":[{"a":1},  {"b":2}]}';
    const out = await edit(text, [{ path: ["l", 2], value: { c: 3 }, insert: true }]);
    expect(out).toContain('{"a":1},  {"b":2},  {"c":3}');
    expect(await edit(out, [{ path: ["l", 2], value: undefined }])).toBe(text);
    expect(await edit(text, [{ path: ["l", 0], value: undefined }])).toBe('{"l":[{"b":2}]}');
  });

  it("keeps a byte order mark", async () => {
    const out = await edit("﻿{}\n", [{ path: ["a"], value: 1 }]);
    expect(out.charCodeAt(0)).toBe(0xfeff);
  });
});

describe("list helpers", () => {
  const ours = (x: unknown) => x === "ours";

  it("putInList appends after dropping stale items, or creates the list", () => {
    expect(putInList(undefined, ["h", "e"], "n", ours)).toEqual([
      { path: ["h", "e"], value: ["n"] },
    ]);
    expect(putInList(["a", "ours", "b"], ["h", "e"], "n", ours)).toEqual([
      { path: ["h", "e", 1], value: undefined },
      { path: ["h", "e", 2], value: "n", insert: true },
    ]);
  });

  it("dropFromList removes items, or the whole key when nothing else is left", () => {
    expect(dropFromList(["a"], ["l"], ours)).toEqual([]);
    expect(dropFromList(["ours"], ["l"], ours)).toEqual([{ path: ["l"], value: undefined }]);
    expect(dropFromList(["ours", "a", "ours"], ["l"], ours)).toEqual([
      { path: ["l", 2], value: undefined },
      { path: ["l", 0], value: undefined },
    ]);
  });
});

describe("sameJson", () => {
  it("ignores key order but not array order", () => {
    expect(sameJson({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
    expect(sameJson([1, 2], [2, 1])).toBe(false);
    expect(sameJson({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  });
});
