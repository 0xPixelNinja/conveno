import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readSettings,
  WORKER_ASK_TIMEOUT_CHOICES,
  workerAccessOf,
  workerAskTimeoutOf,
  workerUnansweredOf,
  writeSettings,
} from "./settings.js";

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

  it("keeps a known helper access and drops an unknown one", () => {
    const p = join(dir, "settings.json");
    writeSettings(p, { workerAccess: "read" });
    expect(readSettings(p)).toEqual({ workerAccess: "read" });
    writeFileSync(p, '{"workerAccess":"root"}');
    expect(readSettings(p)).toEqual({});
  });

  it("ignores keys older versions wrote, and drops them on the next write", () => {
    const p = join(dir, "settings.json");
    writeFileSync(p, '{"leadCli":"codex","leadAnswersHelpers":true,"tools":["codex"]}');
    expect(readSettings(p)).toEqual({ tools: ["codex"] });
    writeSettings(p, { acpAdapterNpx: true });
    expect(JSON.parse(readFileSync(p, "utf8"))).toEqual({ tools: ["codex"], acpAdapterNpx: true });
  });

  it("keeps the helper choices, drops values it does not know, and has defaults", () => {
    const p = join(dir, "settings.json");
    expect(workerAccessOf({})).toBe("full");
    expect(workerUnansweredOf({})).toBe("deny");
    expect(workerAskTimeoutOf({})).toBe(1800);
    writeSettings(p, { workerAccess: "full", workerUnanswered: "allow", workerAskTimeoutSec: 300 });
    expect(readSettings(p)).toEqual({
      workerAccess: "full",
      workerUnanswered: "allow",
      workerAskTimeoutSec: 300,
    });
    writeFileSync(p, '{"workerAccess":"root","workerUnanswered":1,"workerAskTimeoutSec":90}');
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

  it("keeps the chosen tools, drops unknown names and repeats, and ignores a non-list", () => {
    const p = join(dir, "settings.json");
    writeSettings(p, { tools: ["claude", "codex"] });
    expect(readSettings(p)).toEqual({ tools: ["claude", "codex"] });
    writeFileSync(p, '{"tools":["codex","nope","codex",3]}');
    expect(readSettings(p)).toEqual({ tools: ["codex"] });
    writeFileSync(p, '{"tools":"claude"}');
    expect(readSettings(p)).toEqual({});
  });

  it("removes a key written as null", () => {
    const p = join(dir, "settings.json");
    writeSettings(p, { acpAdapterNpx: true, tools: ["codex"] });
    writeSettings(p, { acpAdapterNpx: null });
    expect(readSettings(p)).toEqual({ tools: ["codex"] });
  });

  it("reads the helper permission settings and ignores other values", () => {
    const p = join(dir, "settings.json");
    writeFileSync(p, '{"workerUnanswered":"allow","workerAskTimeoutSec":300}');
    expect(readSettings(p)).toEqual({ workerUnanswered: "allow", workerAskTimeoutSec: 300 });
    writeFileSync(p, '{"workerUnanswered":"maybe","workerAskTimeoutSec":90}');
    expect(readSettings(p)).toEqual({});
    expect(workerAskTimeoutOf({})).toBe(1800);
    expect(workerAskTimeoutOf({ workerAskTimeoutSec: 60 })).toBe(60);
  });
});

describe("limits and waiting settings", () => {
  it("reads the limits and ignores a value that is not a choice", () => {
    const p = join(dir, "settings.json");
    writeSettings(p, { autoTurnsPerHour: 1000, autoHops: 0 });
    expect(readSettings(p)).toEqual({ autoTurnsPerHour: 1000, autoHops: 0 });
    writeFileSync(p, JSON.stringify({ autoTurnsPerHour: 7, autoHops: "50" }));
    expect(readSettings(p)).toEqual({});
  });

  it("keeps 'until I answer' (0) as a wait choice", () => {
    const p = join(dir, "settings.json");
    expect(WORKER_ASK_TIMEOUT_CHOICES).toContain(0);
    writeSettings(p, { workerAskTimeoutSec: 0 });
    expect(workerAskTimeoutOf(readSettings(p))).toBe(0);
  });
});
