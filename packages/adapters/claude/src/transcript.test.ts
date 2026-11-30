import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConvenoClient, TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeAdapter } from "./index.js";
import {
  claudeTranscript,
  locateClaudeTranscript,
  parseClaudeLine,
  projectSlug,
} from "./transcript.js";

let home: string;
let env: TranscriptEnv;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-claude-"));
  env = { home, platform: "linux", env: {} };
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const at = (iso: string) => new Date(iso);

/** Write a transcript file with fixed modification time. */
async function write(path: string, lines: unknown[], mtime = "2026-11-30T10:30:00.000Z") {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  await utimes(path, at(mtime), at(mtime));
}

const user = (text: unknown, extra: Record<string, unknown> = {}) => ({
  type: "user",
  message: { role: "user", content: text },
  timestamp: "2026-11-30T10:01:00.000Z",
  cwd: "/work/api",
  sessionId: "s1",
  ...extra,
});
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  message: { role: "assistant", content },
  timestamp: "2026-11-30T10:02:00.000Z",
  cwd: "/work/api",
  sessionId: "s1",
  ...extra,
});

describe("parseClaudeLine", () => {
  it("reads a typed prompt, in both content shapes", () => {
    expect(parseClaudeLine(user("fix it"))).toEqual([
      { role: "user", text: "fix it", at: "2026-11-30T10:01:00.000Z" },
    ]);
    expect(parseClaudeLine(user([{ type: "text", text: "and test" }]))[0]?.text).toBe("and test");
  });

  it("splits an assistant turn into text and tool calls, in order", () => {
    const out = parseClaudeLine(
      assistant([
        { type: "thinking", thinking: "private reasoning" },
        { type: "text", text: "Running tests." },
        { type: "tool_use", name: "Bash", input: { command: "pnpm test" } },
      ]),
    );
    expect(out.map((e) => e.role)).toEqual(["assistant", "tool"]);
    expect(out[0]?.text).toBe("Running tests.");
    expect(out[1]?.text).toBe('Bash {"command":"pnpm test"}');
    expect(JSON.stringify(out)).not.toContain("private reasoning");
  });

  it("reads tool results as tool entries", () => {
    const out = parseClaudeLine(
      user([
        {
          type: "tool_result",
          tool_use_id: "t1",
          content: [{ type: "text", text: "ok 12 passed" }],
        },
      ]),
    );
    expect(out).toEqual([{ role: "tool", text: "ok 12 passed", at: "2026-11-30T10:01:00.000Z" }]);
    expect(
      parseClaudeLine(user([{ type: "tool_result", tool_use_id: "t1", content: "plain" }]))[0]
        ?.text,
    ).toBe("plain");
  });

  it("skips sub-agent turns, injected messages, reminders and other record types", () => {
    expect(parseClaudeLine(user("x", { isSidechain: true }))).toEqual([]);
    expect(parseClaudeLine(user("x", { isMeta: true }))).toEqual([]);
    expect(parseClaudeLine(user("<system-reminder>be brief</system-reminder>"))).toEqual([]);
    expect(
      parseClaudeLine(
        user([
          { type: "text", text: "<system-reminder>x</system-reminder>" },
          { type: "text", text: "real words" },
        ]),
      ).map((e) => e.text),
    ).toEqual(["real words"]);
    expect(parseClaudeLine({ type: "summary", summary: "s" })).toEqual([]);
    expect(parseClaudeLine({ type: "file-history-snapshot" })).toEqual([]);
    expect(parseClaudeLine({ type: "user", message: "odd" })).toEqual([]);
  });
});

describe("locateClaudeTranscript", () => {
  const cwd = "/work/api";
  const projects = () => join(home, ".claude", "projects");
  const query = { cwd, startedAt: START, lastTurns: 5 };

  it("slugs the working directory the way Claude Code does", () => {
    expect(projectSlug("/work/api")).toBe("-work-api");
    expect(projectSlug("C:\\Users\\me\\my app")).toBe("C--Users-me-my-app");
  });

  it("uses the transcript path a hook reported", async () => {
    const file = join(home, "elsewhere", "t.jsonl");
    await write(file, [user("hi")]);
    const r = await locateClaudeTranscript({ ...query, transcriptPath: file }, env);
    expect(r).toEqual({ path: file });
  });

  it("ignores a reported path that is relative, not .jsonl, or missing", async () => {
    await write(join(projects(), "-work-api", "a.jsonl"), [user("hi")]);
    for (const transcriptPath of ["rel/t.jsonl", join(home, "x.txt"), join(home, "gone.jsonl")]) {
      const r = await locateClaudeTranscript({ ...query, transcriptPath }, env);
      expect(r).toEqual({ path: join(projects(), "-work-api", "a.jsonl") });
    }
  });

  it("finds a session by its CLI id, even in another project directory", async () => {
    const file = join(projects(), "-somewhere-else", "abc-123.jsonl");
    await write(file, [user("hi")], "2025-01-01T00:00:00.000Z");
    expect(await locateClaudeTranscript({ ...query, cliSessionId: "abc-123" }, env)).toEqual({
      path: file,
    });
  });

  it("chooses the most recently written transcript of the directory since the session started", async () => {
    const dir = join(projects(), "-work-api");
    await write(join(dir, "old.jsonl"), [user("old")], "2026-11-29T09:00:00.000Z");
    await write(join(dir, "mid.jsonl"), [user("mid")], "2026-11-30T10:10:00.000Z");
    await write(join(dir, "new.jsonl"), [user("new")], "2026-11-30T10:40:00.000Z");
    expect(await locateClaudeTranscript(query, env)).toEqual({ path: join(dir, "new.jsonl") });
  });

  it("does not return a transcript from before the session started", async () => {
    await write(
      join(projects(), "-work-api", "old.jsonl"),
      [user("old")],
      "2026-11-29T09:00:00.000Z",
    );
    expect(await locateClaudeTranscript(query, env)).toMatchObject({ error: expect.any(String) });
  });

  it("falls back to the cwd recorded inside, when the directory name is a hash", async () => {
    const hashed = join(projects(), "73295dabccd14c56", "h.jsonl");
    await write(hashed, [user("hi", { cwd })]);
    await write(join(projects(), "aaaaaaaaaaaaaaaa", "o.jsonl"), [user("hi", { cwd: "/other" })]);
    expect(await locateClaudeTranscript(query, env)).toEqual({ path: hashed });
  });

  it("honours CLAUDE_CONFIG_DIR", async () => {
    const dir = join(home, "custom");
    const file = join(dir, "projects", "-work-api", "c.jsonl");
    await write(file, [user("hi")]);
    const r = await locateClaudeTranscript(query, { ...env, env: { CLAUDE_CONFIG_DIR: dir } });
    expect(r).toEqual({ path: file });
  });
});

describe("claudeTranscript.read", () => {
  const cwd = "/work/api";
  const file = () => join(home, ".claude", "projects", "-work-api", "s1.jsonl");
  const q = (lastTurns: number) => ({ cwd, startedAt: START, lastTurns });

  it("returns the last N entries, oldest first, and says there are more", async () => {
    await write(file(), [
      user("one"),
      assistant([{ type: "text", text: "two" }]),
      user("three"),
      assistant([{ type: "text", text: "four" }]),
    ]);
    const r = await claudeTranscript.read(q(2), env);
    expect(r).toMatchObject({ ok: true, more: true });
    if (r.ok) expect(r.entries.map((e) => e.text)).toEqual(["three", "four"]);
    const all = await claudeTranscript.read(q(10), env);
    if (all.ok) {
      expect(all.entries).toHaveLength(4);
      expect(all.more).toBe(false);
    }
  });

  it("reads only the tail of a large file and drops the line the window cut", async () => {
    const filler = "z".repeat(2_000);
    const lines = Array.from({ length: 400 }, (_, i) => user(`msg ${i} ${filler}`));
    await write(file(), lines);
    const r = await claudeTranscript.read(q(3), env);
    if (!r.ok) throw new Error(r.message);
    expect(r.entries.map((e) => e.text.slice(0, 7))).toEqual(["msg 397", "msg 398", "msg 399"]);
    expect(r.more).toBe(true);
  });

  it("widens the window when the tail holds mostly records that are not turns", async () => {
    const noise = Array.from({ length: 300 }, () => ({
      type: "system",
      content: "n".repeat(2_000),
    }));
    await write(file(), [user("early"), ...noise]);
    const r = await claudeTranscript.read(q(1), env);
    if (!r.ok) throw new Error(r.message);
    expect(r.entries.map((e) => e.text)).toEqual(["early"]);
  });

  it("skips lines that are not JSON", async () => {
    await mkdir(join(file(), ".."), { recursive: true });
    await writeFile(file(), `not json\n${JSON.stringify(user("ok"))}\n{"cut":`);
    await utimes(file(), at("2026-11-30T10:30:00.000Z"), at("2026-11-30T10:30:00.000Z"));
    const r = await claudeTranscript.read(q(5), env);
    if (r.ok) expect(r.entries.map((e) => e.text)).toEqual(["ok"]);
    else throw new Error(r.message);
  });

  it("answers not_found, never throws", async () => {
    const r = await claudeTranscript.read(q(5), env);
    expect(r).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("is the adapter's transcript capability", () => {
    expect(claudeAdapter.transcript).toBe(claudeTranscript);
  });
});

describe("the hook reports the CLI session", () => {
  it("sends session_id and transcript_path to the daemon beside the delivery", async () => {
    const setCliInfo = vi.fn(async () => ({ updated: true }));
    const client = {
      "session.byHost": async () => ({ session: { id: "S1", cli: "claude" } }),
      "message.deliver": async () => ({ messages: [], remaining: 0 }),
      "turn.start": async () => ({}),
      "session.setCliInfo": setCliInfo,
    } as unknown as ConvenoClient;
    const input = {
      session_id: "abc123",
      transcript_path: "/home/u/.claude/projects/p/abc123.jsonl",
    };
    const out = await claudeAdapter.hook("UserPromptSubmit", input, {
      client,
      hostPid: 4242,
      cli: "claude",
    });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(setCliInfo).toHaveBeenCalledWith({
      pid: 4242,
      cliSessionId: "abc123",
      transcriptPath: "/home/u/.claude/projects/p/abc123.jsonl",
    });
  });

  it("still delivers when the daemon cannot take the info", async () => {
    const client = {
      "session.byHost": async () => ({ session: { id: "S1", cli: "claude" } }),
      "message.deliver": async () => ({ messages: [], remaining: 0 }),
      "turn.start": async () => ({}),
      "session.setCliInfo": async () => {
        throw new Error("old daemon");
      },
    } as unknown as ConvenoClient;
    const out = await claudeAdapter.hook(
      "SessionStart",
      { session_id: "x" },
      { client, hostPid: 1 },
    );
    expect(out.exitCode).toBe(0);
  });
});
