import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendHookLog,
  HOOK_LOG_MAX_BYTES,
  hookLogLine,
  hookLogPath,
  leadLogLine,
  leadLogPath,
} from "./hook-log.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "cvn-hooklog-core-"));
  dirs.push(d);
  return d;
};

describe("lead log line", () => {
  it("has the time, the new lead, the previous one and how it changed", () => {
    const at = new Date("2026-12-02T10:00:00.000Z");
    expect(leadLogLine({ at, lead: "a@repo", previous: null, via: "home" })).toBe(
      "2026-12-02T10:00:00.000Z lead=a@repo previous=none via=home\n",
    );
    expect(leadLogLine({ at, lead: null, previous: "a@repo", via: "departed" })).toContain(
      "lead=none previous=a@repo via=departed",
    );
    expect(leadLogPath("/d")).toMatch(/logs.lead\.log$/);
  });
});

describe("hook log line", () => {
  it("keeps ids that share a prefix apart", () => {
    const a = hookLogLine({
      cli: "codex",
      event: "Stop",
      result: "idle",
      conversationId: "019a1b2c-0000-7aaa-8000-000000000001",
    });
    const b = hookLogLine({
      cli: "grok",
      event: "Stop",
      result: "idle",
      conversationId: "019a1b2c-0000-7aaa-8000-000000000002",
    });
    expect(a).toContain("conv=019a1b2c-0000-7aaa-8000-000000000001 ");
    expect(b).toContain("conv=019a1b2c-0000-7aaa-8000-000000000002 ");
  });

  it("has the time, cli, event, the full conversation id, the session and the result", () => {
    const line = hookLogLine({
      at: new Date("2026-12-02T10:00:00.000Z"),
      cli: "grok",
      event: "SessionStart",
      conversationId: "0123456789abcdef",
      session: "grok@repo-1",
      result: "delivered 2",
    });
    expect(line).toBe(
      "2026-12-02T10:00:00.000Z cli=grok event=SessionStart conv=0123456789abcdef session=grok@repo-1 result=delivered 2 host_ms=- ms=-\n",
    );
  });

  it("logs the time spent finding the host and the whole run, `-` when there is none", () => {
    const at = new Date("2026-12-02T10:00:00.000Z");
    const base = { at, cli: "codex", event: "Stop", result: "idle late" };
    expect(hookLogLine({ ...base, hostMs: 812.4, ms: 2305 })).toContain(
      "result=idle late host_ms=812 ms=2305\n",
    );
    expect(hookLogLine({ ...base, ms: 40 })).toContain("host_ms=- ms=40\n");
  });

  it("says none for no session and keeps odd characters out of the line", () => {
    const line = hookLogLine({
      cli: "claude",
      event: "Stop\nFAKE",
      conversationId: "a\nb c",
      result: "idle",
    });
    expect(line.trimEnd().split("\n")).toHaveLength(1);
    expect(line).toContain("session=none");
    expect(line).toContain("conv=a_b_c");
  });

  it("is under the data dir's logs folder", () => {
    expect(hookLogPath(join("x", "d"))).toBe(join("x", "d", "logs", "hooks.log"));
  });
});

describe("appendHookLog", () => {
  it("creates the folder and appends", () => {
    const path = join(tmp(), "logs", "hooks.log");
    appendHookLog(path, "one\n");
    appendHookLog(path, "two\n");
    expect(readFileSync(path, "utf8")).toBe("one\ntwo\n");
  });

  it("rotates past the size limit and keeps one old file", () => {
    const path = join(tmp(), "hooks.log");
    writeFileSync(path, "x".repeat(HOOK_LOG_MAX_BYTES + 1));
    appendHookLog(path, "new\n");
    expect(readFileSync(path, "utf8")).toBe("new\n");
    expect(readFileSync(`${path}.1`, "utf8")).toHaveLength(HOOK_LOG_MAX_BYTES + 1);
    // A second rotation replaces the old file.
    writeFileSync(path, "y".repeat(10));
    appendHookLog(path, "z\n", 5);
    expect(readFileSync(`${path}.1`, "utf8")).toBe("y".repeat(10));
    expect(existsSync(`${path}.2`)).toBe(false);
  });

  it("never throws", () => {
    const dir = tmp();
    writeFileSync(join(dir, "file"), "");
    expect(() => appendHookLog(join(dir, "file", "x", "hooks.log"), "a\n")).not.toThrow();
  });
});
