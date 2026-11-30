import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newSessionId } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HookContext } from "./adapter.js";
import type { ConvenoClient } from "./client.js";
import { recordCliInfo } from "./hook-meta.js";
import { formatPeek } from "./peek-format.js";
import {
  describeToolCall,
  pickNewestSince,
  readHeadLine,
  readTailLines,
  samePath,
  tailJsonl,
  toIso,
  unsupportedTranscript,
} from "./transcript.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cv-core-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("readTailLines and tailJsonl", () => {
  it("reads a small file whole and reports nothing before it", async () => {
    const p = join(dir, "a.jsonl");
    await writeFile(p, '{"n":1}\n{"n":2}\n\n{"n":3}');
    const r = await readTailLines(p, () => true);
    expect(r).toEqual({ lines: ['{"n":1}', '{"n":2}', '{"n":3}'], more: false });
  });

  it("reads CRLF files", async () => {
    const p = join(dir, "crlf.jsonl");
    await writeFile(p, '{"n":1}\r\n{"n":2}\r\n');
    expect((await readTailLines(p, () => true)).lines).toEqual(['{"n":1}', '{"n":2}']);
  });

  it("returns the last entries of a file larger than the first window", async () => {
    const p = join(dir, "big.jsonl");
    const lines = Array.from({ length: 300 }, (_, i) =>
      JSON.stringify({ n: i, pad: "p".repeat(1500) }),
    );
    await writeFile(p, `${lines.join("\n")}\n`);
    const r = await tailJsonl(p, 4, (o) => [{ role: "user", text: String(o.n) }]);
    expect(r.entries.map((e) => e.text)).toEqual(["296", "297", "298", "299"]);
    expect(r.more).toBe(true);
  });

  it("stops widening at the byte cap", async () => {
    const p = join(dir, "cap.jsonl");
    await writeFile(
      p,
      `${Array.from({ length: 100 }, () => JSON.stringify({ x: "y".repeat(5_000) })).join("\n")}\n`,
    );
    const r = await readTailLines(p, () => false, 300_000);
    expect(r.lines.length).toBeLessThan(100);
    expect(r.more).toBe(true);
  });

  it("reads the first line of a file", async () => {
    const p = join(dir, "h.jsonl");
    await writeFile(p, `first\n${"x".repeat(100)}\n`);
    expect(await readHeadLine(p)).toBe("first");
    expect(await readHeadLine(p, 3)).toBeNull();
    await writeFile(p, "");
    expect(await readHeadLine(p)).toBeNull();
  });
});

describe("helpers", () => {
  it("compares paths without trailing separators, and case only on Windows", () => {
    expect(samePath("/a/b/", "/a/b", "linux")).toBe(true);
    expect(samePath("/a/B", "/a/b", "linux")).toBe(false);
    expect(samePath("C:\\Work\\Api\\", "c:/work/api", "win32")).toBe(true);
  });

  it("picks the newest candidate since the start, with some slack", () => {
    const c = [{ mtimeMs: 1000 }, { mtimeMs: 9000 }, { mtimeMs: 5000 }];
    expect(pickNewestSince(c, new Date(4000).toISOString(), 0)).toEqual({ mtimeMs: 9000 });
    expect(pickNewestSince(c, new Date(10_000).toISOString(), 0)).toBeUndefined();
    expect(pickNewestSince(c, new Date(5500).toISOString(), 1000)).toEqual({ mtimeMs: 9000 });
  });

  it("normalizes timestamps and clips tool calls", () => {
    expect(toIso("2026-11-30T10:00:00Z")).toBe("2026-11-30T10:00:00.000Z");
    expect(toIso(1_700_000_000_000)).toBe("2023-11-14T22:13:20.000Z");
    expect(toIso("nope")).toBeUndefined();
    expect(describeToolCall("Bash", { command: "ls" })).toBe('Bash {"command":"ls"}');
    expect(describeToolCall("x", "y".repeat(1000)).length).toBeLessThan(420);
  });

  it("an unsupported reader names the CLI and says why", async () => {
    const r = await unsupportedTranscript("cursor", "no docs").read(
      { cwd: "/", startedAt: "2026-01-01T00:00:00.000Z", lastTurns: 1 },
      { home: "/", platform: "linux", env: {} },
    );
    expect(r).toEqual({
      ok: false,
      reason: "unsupported",
      message: "peek not supported for cursor yet: no docs.",
    });
  });
});

describe("recordCliInfo", () => {
  const ctx = (setCliInfo: unknown, ownerCli = "claude"): HookContext => ({
    client: {
      "session.byHost": async () => ({ session: { id: "S1", cli: ownerCli } }),
      "session.setCliInfo": setCliInfo,
    } as unknown as ConvenoClient,
    hostPid: 321,
    cli: "claude",
  });

  it("reports session_id and an absolute .jsonl transcript_path", async () => {
    const f = vi.fn(async () => ({ updated: true }));
    await recordCliInfo(ctx(f), { session_id: "s1", transcript_path: "/x/y.jsonl", other: 1 });
    expect(f).toHaveBeenCalledWith({ pid: 321, cliSessionId: "s1", transcriptPath: "/x/y.jsonl" });
  });

  it("drops a path that is relative or not .jsonl, and sends nothing without either field", async () => {
    const f = vi.fn(async () => ({ updated: true }));
    await recordCliInfo(ctx(f), { session_id: "s1", transcript_path: "rel.jsonl" });
    expect(f).toHaveBeenLastCalledWith({ pid: 321, cliSessionId: "s1" });
    await recordCliInfo(ctx(f), { transcript_path: "/etc/passwd" });
    await recordCliInfo(ctx(f), "text");
    await recordCliInfo(ctx(f), null);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when the host process belongs to a session of another CLI", async () => {
    const f = vi.fn(async () => ({ updated: true }));
    await recordCliInfo(ctx(f, "grok"), { session_id: "s1" });
    expect(f).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    await expect(
      recordCliInfo(
        ctx(async () => Promise.reject(new Error("x"))),
        { session_id: "s" },
      ),
    ).resolves.toBeUndefined();
    await expect(
      recordCliInfo({ client: {} as ConvenoClient, hostPid: 1 }, { session_id: "s" }),
    ).resolves.toBeUndefined();
  });
});

describe("formatPeek", () => {
  const res = {
    session: { id: newSessionId(), name: "codex@api-1" as never, cli: "codex" as const },
    turns: [
      { role: "user" as const, text: "go" },
      { role: "assistant" as const, text: "ok", at: "2026-11-30T10:00:00.000Z" },
    ],
    truncated: true,
    redacted: true as const,
    redactions: 1,
  };

  it("frames the text for a model", () => {
    const t = formatPeek(res, { notice: true });
    expect(t.startsWith("[conveno] Last 2 turns of codex@api-1 (codex).")).toBe(true);
    expect(t).toContain("not from the user");
    expect(t).toContain("Earlier turns, or long text, are left out.");
    expect(t).toContain("[assistant 2026-11-30T10:00:00.000Z]\nok");
  });

  it("omits the notice for a person and handles no turns", () => {
    expect(formatPeek(res, { notice: false })).not.toContain("[conveno]");
    expect(formatPeek({ ...res, turns: [], truncated: false }, { notice: false })).toContain(
      "no turns yet",
    );
  });
});
