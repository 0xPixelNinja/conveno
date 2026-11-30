import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  copilotTranscript,
  locateCopilotSession,
  parseCopilotEvent,
  yamlCwd,
} from "./transcript.js";

let home: string;
let env: TranscriptEnv;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-copilot-"));
  env = { home, platform: "linux", env: {} };
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const ev = (
  type: string,
  data: Record<string, unknown>,
  timestamp = "2026-11-30T10:05:00.000Z",
) => ({
  type,
  data,
  id: "e",
  timestamp,
});

async function session(
  id: string,
  opts: { cwd?: string; events: unknown[]; mtime: string; yaml?: boolean },
) {
  const dir = join(home, ".copilot", "session-state", id);
  await mkdir(dir, { recursive: true });
  if (opts.cwd && opts.yaml !== false) {
    await writeFile(
      join(dir, "workspace.yaml"),
      `id: ${id}\ncwd: ${opts.cwd}\ncreated_at: 2026-11-30T10:00:01Z\n`,
    );
  }
  const file = join(dir, "events.jsonl");
  await writeFile(file, `${opts.events.map((e) => JSON.stringify(e)).join("\n")}\n`);
  await utimes(file, new Date(opts.mtime), new Date(opts.mtime));
  await utimes(dir, new Date(opts.mtime), new Date(opts.mtime));
  return dir;
}

describe("parseCopilotEvent", () => {
  it("maps user and assistant messages and tool requests", () => {
    expect(parseCopilotEvent(ev("user.message", { content: "fix the lint" }))).toEqual([
      { role: "user", text: "fix the lint", at: "2026-11-30T10:05:00.000Z" },
    ]);
    const out = parseCopilotEvent(
      ev("assistant.message", {
        content: "On it.",
        toolRequests: [
          { name: "bash", arguments: { command: "pnpm lint" }, intentionSummary: "lint" },
        ],
      }),
    );
    expect(out.map((e) => [e.role, e.text])).toEqual([
      ["assistant", "On it."],
      ["tool", 'bash {"command":"pnpm lint"}'],
    ]);
  });

  it("maps a tool result and skips sub-agents and unknown events", () => {
    expect(
      parseCopilotEvent(ev("tool.execution_complete", { result: { content: "3 problems" } }))[0]
        ?.text,
    ).toBe("3 problems");
    expect(parseCopilotEvent(ev("user.message", { content: "x", agentId: "sub" }))).toEqual([]);
    expect(parseCopilotEvent(ev("assistant.turn_start", {}))).toEqual([]);
    expect(parseCopilotEvent(ev("assistant.message", { content: "", toolRequests: [] }))).toEqual(
      [],
    );
  });

  it("reads the cwd line of workspace.yaml, quoted or not", () => {
    expect(yamlCwd("id: a\ncwd: /work/api\n")).toBe("/work/api");
    expect(yamlCwd('cwd: "C:\\Users\\me\\app"\n')).toBe("C:\\Users\\me\\app");
    expect(yamlCwd("id: a\n")).toBeUndefined();
  });
});

describe("locateCopilotSession", () => {
  const q = { cwd: "/work/api", startedAt: START, lastTurns: 5 };

  it("finds the session by its id", async () => {
    const dir = await session("sid-1", {
      cwd: "/elsewhere",
      events: [ev("user.message", { content: "x" })],
      mtime: "2026-09-01T00:00:00.000Z",
    });
    expect(await locateCopilotSession({ ...q, cliSessionId: "sid-1" }, env)).toEqual({ dir });
  });

  it("matches workspace.yaml cwd and picks the newest written since the start", async () => {
    await session("a", { cwd: "/other", events: [], mtime: "2026-11-30T10:50:00.000Z" });
    await session("b", { cwd: "/work/api", events: [], mtime: "2026-11-30T10:10:00.000Z" });
    const newest = await session("c", {
      cwd: "/work/api",
      events: [],
      mtime: "2026-11-30T10:40:00.000Z",
    });
    await session("d", { cwd: "/work/api", events: [], mtime: "2026-11-29T10:40:00.000Z" });
    expect(await locateCopilotSession(q, env)).toEqual({ dir: newest });
  });

  it("falls back to the session.start event when there is no workspace.yaml", async () => {
    const dir = await session("e", {
      yaml: false,
      events: [ev("session.start", { sessionId: "e", context: { cwd: "/work/api" } })],
      mtime: "2026-11-30T10:20:00.000Z",
    });
    expect(await locateCopilotSession(q, env)).toEqual({ dir });
  });

  it("honours COPILOT_HOME", async () => {
    const custom = join(home, "ch");
    const dir = join(custom, "session-state", "z");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "events.jsonl"), "");
    expect(
      await locateCopilotSession(
        { ...q, cliSessionId: "z" },
        { ...env, env: { COPILOT_HOME: custom } },
      ),
    ).toEqual({ dir });
  });
});

describe("copilotTranscript.read", () => {
  it("returns the last turns", async () => {
    await session("a", {
      cwd: "/work/api",
      mtime: "2026-11-30T10:30:00.000Z",
      events: [
        ev("session.start", { sessionId: "a" }),
        ev("user.message", { content: "one" }),
        ev("assistant.message", { content: "two" }),
        ev("user.message", { content: "three" }),
      ],
    });
    const r = await copilotTranscript.read(
      { cwd: "/work/api", startedAt: START, lastTurns: 2 },
      env,
    );
    if (!r.ok) throw new Error(r.message);
    expect(r.entries.map((e) => e.text)).toEqual(["two", "three"]);
    expect(r.more).toBe(true);
  });

  it("answers not_found", async () => {
    expect(
      await copilotTranscript.read({ cwd: "/x", startedAt: START, lastTurns: 2 }, env),
    ).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });
});
