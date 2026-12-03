import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findModelOption,
  menuFromConfigOptions,
  modelLabel,
  parseWorkerModels,
  readModelMenus,
  resolveWorkerModel,
  writeModelMenu,
} from "./worker-models.js";

const CLAUDE_OPTIONS = [
  {
    id: "model",
    category: "model",
    currentValue: "opus",
    options: [
      { value: "default", name: "Default" },
      { value: "opus", name: "Opus" },
      { value: "sonnet", name: "Sonnet" },
    ],
  },
  {
    id: "effort",
    category: "thought_level",
    currentValue: "default",
    options: [{ value: "low" }, { value: "high", name: "High" }],
  },
  { id: "mode", category: "mode", currentValue: "plan", options: [{ value: "plan" }] },
];

describe("worker models", () => {
  it("finds model and effort options by category, else by id, flattening groups", () => {
    expect(findModelOption(CLAUDE_OPTIONS, "model")?.values.map((v) => v.value)).toEqual([
      "default",
      "opus",
      "sonnet",
    ]);
    const grouped = [
      {
        id: "reasoning_effort",
        currentValue: "high",
        options: [{ group: "g", options: [{ value: "low" }, { value: "high" }] }],
      },
    ];
    expect(findModelOption(grouped, "effort")).toEqual({
      id: "reasoning_effort",
      current: "high",
      values: [
        { value: "low", name: "low" },
        { value: "high", name: "high" },
      ],
    });
    expect(findModelOption(undefined, "model")).toBeUndefined();
  });

  it("builds a menu and a label", () => {
    const m = menuFromConfigOptions(CLAUDE_OPTIONS, "2026-12-03T00:00:00.000Z");
    expect(m.current).toEqual({ model: "opus", effort: "default" });
    expect(m.efforts.map((e) => e.name)).toEqual(["low", "High"]);
    expect(modelLabel(m.current)).toBe("opus · default");
    expect(modelLabel({})).toBeUndefined();
  });

  it("resolves per field: request first, then the user's default", () => {
    expect(resolveWorkerModel({ model: "sonnet" }, { model: "opus", effort: "high" })).toEqual({
      model: "sonnet",
      effort: "high",
    });
    expect(resolveWorkerModel(undefined, undefined)).toEqual({});
    expect(resolveWorkerModel({ model: "  " }, { model: "haiku" })).toEqual({ model: "haiku" });
  });

  it("parses settings and drops junk", () => {
    expect(
      parseWorkerModels({ claude: { model: "sonnet" }, nope: { model: "x" }, grok: { model: 3 } }),
    ).toEqual({ claude: { model: "sonnet" } });
    expect(parseWorkerModels("x")).toEqual({});
  });

  it("remembers a menu per CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "cvn-wm-"));
    try {
      const path = join(dir, "worker-models.json");
      expect(readModelMenus(path)).toEqual({});
      const m = menuFromConfigOptions(CLAUDE_OPTIONS, "t1");
      writeModelMenu(path, "claude", m);
      writeModelMenu(path, "grok", { models: [], efforts: [], current: {}, at: "t2" });
      const all = readModelMenus(path);
      expect(all.claude?.models).toHaveLength(3);
      expect(all.grok?.at).toBe("t2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
