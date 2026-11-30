import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConvenoClient, TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexAdapter } from "./index.js";
import { codexTranscript, locateCodexRollout, parseCodexLine } from "./transcript.js";

let home: string;
let env: TranscriptEnv;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-codex-"));
  env = { home, platform: "linux", env: {} };
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const ID1 = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ID2 = "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

const meta = (cwd: string, id: string) => ({
  timestamp: "2026-11-30T10:00:01.000Z",
  type: "session_meta",
  payload: {
    id,
    session_id: id,
    cwd,
    timestamp: "2026-11-30T10:00:01.000Z",
    base_instructions: { text: "x".repeat(30_000) },
  },
});
const message = (role: string, type: string, text: string, ts = "2026-11-30T10:05:00.000Z") => ({
  timestamp: ts,
  type: "response_item",
  payload: { type: "message", role, content: [{ type, text }] },
});

async function rollout(day: string, id: string, lines: unknown[], mtime: string) {
  const [y, m, d] = day.split("-") as [string, string, string];
  const path = join(home, ".codex", "sessions", y, m, d, `rollout-${day}T10-00-01-${id}.jsonl`);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  await utimes(path, new Date(mtime), new Date(mtime));
  return path;
}

describe("parseCodexLine", () => {
  it("reads user and assistant messages", () => {
    expect(parseCodexLine(message("user", "input_text", "do the thing"))).toEqual([
      { role: "user", text: "do the thing", at: "2026-11-30T10:05:00.000Z" },
    ]);
    expect(parseCodexLine(message("assistant", "output_text", "done"))[0]?.role).toBe("assistant");
  });

  it("skips developer messages and context the CLI injects", () => {
    expect(parseCodexLine(message("developer", "input_text", "rules"))).toEqual([]);
    expect(
      parseCodexLine(message("user", "input_text", "<environment_context>\n<cwd>/x</cwd>")),
    ).toEqual([]);
    expect(
      parseCodexLine(message("user", "input_text", "# AGENTS.md instructions for /x")),
    ).toEqual([]);
  });

  it("reads tool calls and their outputs", () => {
    const call = parseCodexLine({
      timestamp: "2026-11-30T10:06:00.000Z",
      type: "response_item",
      payload: {
        type: "function_call",
        name: "shell",
        arguments: '{"command":["ls"]}',
        call_id: "c1",
      },
    });
    expect(call).toEqual([
      { role: "tool", text: 'shell {"command":["ls"]}', at: "2026-11-30T10:06:00.000Z" },
    ]);
    const out = (output: unknown) =>
      parseCodexLine({
        type: "response_item",
        payload: { type: "function_call_output", call_id: "c1", output },
      });
    expect(out("file.txt")[0]?.text).toBe("file.txt");
    expect(out({ content: "from object" })[0]?.text).toBe("from object");
    expect(
      parseCodexLine({
        type: "response_item",
        payload: { type: "local_shell_call", action: { command: ["git", "status"] } },
      })[0]?.text,
    ).toBe("shell git status");
  });

  it("skips reasoning, event messages and other record types", () => {
    expect(
      parseCodexLine({ type: "response_item", payload: { type: "reasoning", summary: [] } }),
    ).toEqual([]);
    expect(
      parseCodexLine({ type: "event_msg", payload: { type: "user_message", message: "dup" } }),
    ).toEqual([]);
    expect(parseCodexLine({ type: "turn_context", payload: {} })).toEqual([]);
  });
});

describe("locateCodexRollout", () => {
  const q = { cwd: "/work/api", startedAt: START, lastTurns: 5 };

  it("uses the transcript path a hook reported", async () => {
    const file = await rollout(
      "2026-11-30",
      ID1,
      [meta("/elsewhere", ID1)],
      "2026-11-30T10:30:00.000Z",
    );
    expect(await locateCodexRollout({ ...q, transcriptPath: file }, env)).toEqual({ path: file });
  });

  it("finds a rollout by thread id in any day, for a resumed session", async () => {
    const file = await rollout(
      "2026-09-01",
      ID1,
      [meta("/work/api", ID1)],
      "2026-11-30T10:30:00.000Z",
    );
    expect(await locateCodexRollout({ ...q, cliSessionId: ID1 }, env)).toEqual({ path: file });
  });

  it("matches by cwd in the first line and picks the newest since the start", async () => {
    await rollout("2026-11-30", ID1, [meta("/other", ID1)], "2026-11-30T10:50:00.000Z");
    const older = await rollout(
      "2026-11-30",
      ID2,
      [meta("/work/api", ID2)],
      "2026-11-30T10:10:00.000Z",
    );
    expect(await locateCodexRollout(q, env)).toEqual({ path: older });
    const newer = await rollout(
      "2026-11-30",
      "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d",
      [meta("/work/api/", "x")],
      "2026-11-30T10:40:00.000Z",
    );
    expect(await locateCodexRollout(q, env)).toEqual({ path: newer });
  });

  it("skips rollouts last written before the session started, and old day folders", async () => {
    await rollout("2026-11-30", ID1, [meta("/work/api", ID1)], "2026-11-30T09:00:00.000Z");
    await rollout("2026-10-01", ID2, [meta("/work/api", ID2)], "2026-11-30T10:30:00.000Z");
    expect(await locateCodexRollout(q, env)).toMatchObject({ error: expect.any(String) });
  });

  it("honours CODEX_HOME", async () => {
    const custom = join(home, "codex-home");
    const path = join(
      custom,
      "sessions",
      "2026",
      "11",
      "30",
      `rollout-2026-11-30T10-00-01-${ID1}.jsonl`,
    );
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, `${JSON.stringify(meta("/work/api", ID1))}\n`);
    expect(await locateCodexRollout(q, { ...env, env: { CODEX_HOME: custom } })).toEqual({ path });
  });
});

describe("codexTranscript.read", () => {
  it("returns the last turns of the matching rollout", async () => {
    await rollout(
      "2026-11-30",
      ID1,
      [
        meta("/work/api", ID1),
        message("developer", "input_text", "rules"),
        message("user", "input_text", "first"),
        message("assistant", "output_text", "second"),
        {
          type: "response_item",
          payload: { type: "function_call", name: "shell", arguments: "{}" },
        },
        message("user", "input_text", "third"),
      ],
      "2026-11-30T10:30:00.000Z",
    );
    const r = await codexTranscript.read({ cwd: "/work/api", startedAt: START, lastTurns: 3 }, env);
    if (!r.ok) throw new Error(r.message);
    expect(r.entries.map((e) => e.text)).toEqual(["second", "shell {}", "third"]);
    expect(r.more).toBe(true);
  });

  it("answers not_found without throwing", async () => {
    expect(
      await codexTranscript.read({ cwd: "/x", startedAt: START, lastTurns: 3 }, env),
    ).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });

  it("is the adapter's transcript capability", () => {
    expect(codexAdapter.transcript).toBe(codexTranscript);
  });
});

describe("the hook reports the CLI session", () => {
  it("sends the thread id and rollout path", async () => {
    const setCliInfo = vi.fn(async () => ({ updated: true }));
    const client = {
      "session.byHost": async () => ({ session: { id: "S1", cli: "codex" } }),
      "message.deliver": async () => ({ messages: [], remaining: 0 }),
      "turn.start": async () => ({}),
      "session.setCliInfo": setCliInfo,
    } as unknown as ConvenoClient;
    const path = "/home/u/.codex/sessions/2026/11/30/rollout-x.jsonl";
    await codexAdapter.hook(
      "SessionStart",
      { session_id: ID1, transcript_path: path },
      { client, hostPid: 77, cli: "codex" },
    );
    expect(setCliInfo).toHaveBeenCalledWith({ pid: 77, cliSessionId: ID1, transcriptPath: path });
  });
});
