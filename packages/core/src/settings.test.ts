import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSettings, writeSettings } from "./settings.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-settings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("settings", () => {
  it("is empty until something is written", () => {
    expect(readSettings(join(dir, "settings.json"))).toEqual({});
  });

  it("keeps an answer, in a file only the owner can read", () => {
    const p = join(dir, "data", "settings.json");
    writeSettings(p, { acpAdapterNpx: false });
    expect(readSettings(p)).toEqual({ acpAdapterNpx: false });
    if (process.platform !== "win32") expect(statSync(p).mode & 0o077).toBe(0);
  });

  it("keeps a known lead CLI and drops an unknown one", () => {
    const p = join(dir, "settings.json");
    writeSettings(p, { leadCli: "codex" });
    expect(readSettings(p)).toEqual({ leadCli: "codex" });
    writeFileSync(p, '{"leadCli":"nope"}');
    expect(readSettings(p)).toEqual({});
  });

  it("keeps keys it does not know, and ignores a malformed file", () => {
    const p = join(dir, "settings.json");
    writeFileSync(p, '{"other":1}');
    writeSettings(p, { acpAdapterNpx: true });
    expect(JSON.parse(readFileSync(p, "utf8"))).toEqual({ other: 1, acpAdapterNpx: true });
    writeFileSync(p, "not json");
    expect(readSettings(p)).toEqual({});
  });
});
