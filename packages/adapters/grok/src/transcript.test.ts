import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  encodeCwdDirname,
  grokTranscript,
  locateGrokHistory,
  parseGrokItem,
} from "./transcript.js";

let home: string;
let env: TranscriptEnv;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-grok-"));
  env = { home, platform: "linux", env: {} };
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const q = { cwd: "/work/api", startedAt: START, lastTurns: 5 };

async function history(cwdDir: string, id: string, items: unknown[], mtime: string) {
  const dir = join(home, ".grok", "sessions", cwdDir, id);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "chat_history.jsonl");
  await writeFile(file, `${items.map((i) => JSON.stringify(i)).join("\n")}\n`);
  await utimes(file, new Date(mtime), new Date(mtime));
  return file;
}
const userItem = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "user",
  content: [{ type: "text", text }],
  ...extra,
});

describe("parseGrokItem", () => {
  it("reads the typed query out of its wrapper", () => {
    expect(parseGrokItem(userItem("<user_query>\nfix the build\n</user_query>"))).toEqual([
      { role: "user", text: "fix the build" },
    ]);
    expect(parseGrokItem(userItem("plain"))[0]?.text).toBe("plain");
  });

  it("skips synthetic user items and system, reasoning and backend items", () => {
    expect(parseGrokItem(userItem("reminder", { synthetic_reason: "system_reminder" }))).toEqual(
      [],
    );
    expect(parseGrokItem(userItem("typed", { synthetic_reason: "human" }))).toHaveLength(1);
    expect(parseGrokItem({ type: "system", content: "sys" })).toEqual([]);
    expect(parseGrokItem({ type: "reasoning" })).toEqual([]);
    expect(parseGrokItem({ type: "backend_tool_call" })).toEqual([]);
  });

  it("reads assistant text, tool calls and tool results", () => {
    const out = parseGrokItem({
      type: "assistant",
      content: "Looking.",
      tool_calls: [{ id: "1", name: "read_file", arguments: '{"path":"a"}' }],
    });
    expect(out.map((e) => [e.role, e.text])).toEqual([
      ["assistant", "Looking."],
      ["tool", 'read_file {"path":"a"}'],
    ]);
    expect(parseGrokItem({ type: "tool_result", tool_call_id: "1", content: "file body" })).toEqual(
      [{ role: "tool", text: "file body" }],
    );
  });
});

describe("encodeCwdDirname", () => {
  it("encodes like urlencoding::encode: only A-Za-z0-9-_.~ stay", () => {
    expect(encodeCwdDirname("/work/api")).toBe("%2Fwork%2Fapi");
    expect(encodeCwdDirname("/a b/c(d)!")).toBe("%2Fa%20b%2Fc%28d%29%21");
    expect(encodeCwdDirname("C:\\Users\\me")).toBe("C%3A%5CUsers%5Cme");
    expect(encodeCwdDirname("/x-y_z.w~")).toBe("%2Fx-y_z.w~");
  });
});

describe("locateGrokHistory", () => {
  it("finds the session folder under the encoded cwd, newest file since the start", async () => {
    await history("%2Fwork%2Fapi", "s-old", [userItem("old")], "2026-11-29T10:00:00.000Z");
    await history("%2Fwork%2Fapi", "s-a", [userItem("a")], "2026-11-30T10:10:00.000Z");
    const newest = await history(
      "%2Fwork%2Fapi",
      "s-b",
      [userItem("b")],
      "2026-11-30T10:40:00.000Z",
    );
    await history("%2Fwork%2Fweb", "s-w", [userItem("w")], "2026-11-30T10:50:00.000Z");
    expect(await locateGrokHistory(q, env)).toEqual({ path: newest });
  });

  it("uses the session id when a hook reported one", async () => {
    const file = await history(
      "%2Fwork%2Fapi",
      "s-old",
      [userItem("old")],
      "2026-11-29T10:00:00.000Z",
    );
    expect(await locateGrokHistory({ ...q, cliSessionId: "s-old" }, env)).toEqual({ path: file });
  });

  it("finds a hashed directory through its .cwd file", async () => {
    const file = await history(
      "api-0123456789abcdef",
      "s-h",
      [userItem("h")],
      "2026-11-30T10:20:00.000Z",
    );
    await writeFile(join(home, ".grok", "sessions", "api-0123456789abcdef", ".cwd"), "/work/api\n");
    expect(await locateGrokHistory(q, env)).toEqual({ path: file });
  });

  it("honours GROK_HOME", async () => {
    const dir = join(home, "gh", "sessions", "%2Fwork%2Fapi", "s");
    await mkdir(dir, { recursive: true });
    const path = join(dir, "chat_history.jsonl");
    await writeFile(path, "");
    expect(await locateGrokHistory(q, { ...env, env: { GROK_HOME: join(home, "gh") } })).toEqual({
      path,
    });
  });

  it("reports no sessions for the directory", async () => {
    expect(await locateGrokHistory(q, env)).toMatchObject({ error: expect.any(String) });
  });
});

describe("grokTranscript.read", () => {
  it("returns the last turns without timestamps", async () => {
    await history(
      "%2Fwork%2Fapi",
      "s",
      [
        { type: "system", content: "sys" },
        userItem("<user_query>one</user_query>"),
        { type: "assistant", content: "two" },
        userItem("three"),
      ],
      "2026-11-30T10:30:00.000Z",
    );
    const r = await grokTranscript.read({ ...q, lastTurns: 2 }, env);
    if (!r.ok) throw new Error(r.message);
    expect(r.entries).toEqual([
      { role: "assistant", text: "two" },
      { role: "user", text: "three" },
    ]);
    expect(r.more).toBe(true);
  });

  it("answers not_found", async () => {
    expect(await grokTranscript.read(q, env)).toMatchObject({ ok: false, reason: "not_found" });
  });
});
