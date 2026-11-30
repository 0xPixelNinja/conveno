import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageEntriesV2, openCodeTranscript } from "./transcript.js";

// Synthetic fixtures only: the tables and columns are the ones OpenCode 2.4.3 creates
// (reference packages/core/src/session/sql.ts), filled with made-up rows.

// The first node:sqlite import and file creation can take seconds on a cold Windows runner.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-opencode2-"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const T = (iso: string) => Date.parse(iso);
const dbPath = () => join(home, ".local", "share", "opencode", "opencode.db");

interface Msg {
  id: string;
  session: string;
  at: string;
  type: string;
  data?: Record<string, unknown>;
  parts?: Record<string, unknown>[];
}

async function makeDb(
  path: string,
  sessions: { id: string; directory: string; parent?: string; updated: string }[],
  messages: Msg[],
  v1Too = false,
) {
  await mkdir(join(path, ".."), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_id TEXT, directory TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));
  `);
  if (v1Too) {
    db.exec(
      "CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT NOT NULL, title TEXT, time_created INTEGER, time_updated INTEGER);" +
        "CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);" +
        "CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);",
    );
  }
  for (const s of sessions) {
    db.prepare("INSERT INTO session_v2 VALUES (?, 'p', ?, ?, ?, ?)").run(
      s.id,
      s.parent ?? null,
      s.directory,
      T(s.updated),
      T(s.updated),
    );
  }
  let seq = 0;
  for (const m of messages) {
    db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      m.id,
      m.session,
      m.type,
      seq++,
      T(m.at),
      T(m.at),
      JSON.stringify({ time: { created: T(m.at) }, ...m.data }),
    );
    (m.parts ?? []).forEach((p, i) => {
      db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, NULL, ?, ?, ?)").run(
        m.id,
        m.session,
        i,
        String(p.type),
        T(m.at),
        T(m.at),
        JSON.stringify(p),
      );
    });
  }
  db.close();
}

const text = (t: string) => ({ type: "text", text: t });
const query = (cwd: string, extra: Record<string, unknown> = {}) => ({
  cwd,
  startedAt: START,
  lastTurns: 10,
  ...extra,
});

const sessions = [
  { id: "ses_new", directory: "/work/api", updated: "2026-11-30T10:30:00.000Z" },
  { id: "ses_old", directory: "/work/api", updated: "2026-11-01T10:30:00.000Z" },
  { id: "ses_web", directory: "/work/web", updated: "2026-11-30T10:40:00.000Z" },
  {
    id: "ses_child",
    directory: "/work/api",
    parent: "ses_new",
    updated: "2026-11-30T10:50:00.000Z",
  },
];
const messages: Msg[] = [
  {
    id: "msg_1",
    session: "ses_new",
    at: "2026-11-30T10:01:00.000Z",
    type: "user",
    data: { text: "add a test" },
  },
  {
    id: "msg_2",
    session: "ses_new",
    at: "2026-11-30T10:02:00.000Z",
    type: "assistant",
    parts: [
      { type: "reasoning", text: "thinking" },
      text("Adding it."),
      {
        type: "tool",
        name: "execute",
        state: {
          status: "completed",
          input: { code: "run()" },
          content: [{ type: "text", text: "ok" }],
        },
      },
    ],
  },
  {
    id: "msg_3",
    session: "ses_new",
    at: "2026-11-30T10:03:00.000Z",
    type: "synthetic",
    data: { text: "[reminder]" },
  },
  {
    id: "msg_4",
    session: "ses_new",
    at: "2026-11-30T10:04:00.000Z",
    type: "idle",
    data: { outcome: "succeeded" },
  },
  {
    id: "msg_5",
    session: "ses_web",
    at: "2026-11-30T10:05:00.000Z",
    type: "user",
    data: { text: "other" },
  },
];

const envFor = (platform: NodeJS.Platform, extra: Record<string, string> = {}): TranscriptEnv => ({
  home,
  platform,
  env: extra,
});

describe("messageEntriesV2", () => {
  it("maps user text, assistant text and tool calls, and skips the rest", () => {
    const at = T("2026-11-30T10:05:00.000Z");
    expect(messageEntriesV2("user", at, { text: "hi" }, []).map((e) => [e.role, e.text])).toEqual([
      ["user", "hi"],
    ]);
    expect(messageEntriesV2("synthetic", at, { text: "x" }, [])).toEqual([]);
    expect(messageEntriesV2("idle", at, {}, [])).toEqual([]);
    const out = messageEntriesV2("assistant", at, {}, [
      { type: "reasoning", text: "thinking" },
      text("Done."),
      {
        type: "tool",
        name: "execute",
        state: { status: "failed", input: { code: "x" }, error: { message: "boom" } },
      },
    ]);
    expect(out.map((e) => [e.role, e.text])).toEqual([
      ["assistant", "Done."],
      ["tool", 'execute {"code":"x"}'],
      ["tool", "boom"],
    ]);
  });
});

describe("openCodeTranscript.read on a 2.x database", () => {
  it.each(["linux", "darwin", "win32"] as const)(
    "finds the session for the working directory on %s",
    async (platform) => {
      await makeDb(dbPath(), sessions, messages);
      const r = await openCodeTranscript.read(query("/work/api"), envFor(platform));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.entries.map((e) => [e.role, e.text])).toEqual([
        ["user", "add a test"],
        ["assistant", "Adding it."],
        ["tool", 'execute {"code":"run()"}'],
        ["tool", "ok"],
      ]);
    },
  );

  it("matches Windows paths without case or slash differences", async () => {
    await makeDb(
      dbPath(),
      [{ id: "ses_w", directory: "C:\\Users\\me\\Api", updated: "2026-11-30T10:30:00.000Z" }],
      [
        {
          id: "msg_w",
          session: "ses_w",
          at: "2026-11-30T10:31:00.000Z",
          type: "user",
          data: { text: "win" },
        },
      ],
    );
    const r = await openCodeTranscript.read(query("c:/users/me/api"), envFor("win32"));
    expect(r.ok && r.entries[0]?.text).toBe("win");
  });

  it("reads by session id, honours XDG_DATA_HOME and never matches a child or an old session", async () => {
    const xdg = join(home, "xdg");
    await makeDb(join(xdg, "opencode", "opencode.db"), sessions, messages);
    const env = envFor("linux", { XDG_DATA_HOME: xdg });
    const byId = await openCodeTranscript.read(
      query("/elsewhere", { cliSessionId: "ses_web" }),
      env,
    );
    expect(byId.ok && byId.entries[0]?.text).toBe("other");
    const none = await openCodeTranscript.read(query("/nowhere"), env);
    expect(none.ok).toBe(false);
  });

  it("falls back to the 1.x tables when the 2.x tables hold no match", async () => {
    await makeDb(dbPath(), [], [], true);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath());
    db.prepare("INSERT INTO session VALUES ('ses_v1', 'p', NULL, '/work/api', 't', ?, ?)").run(
      T("2026-11-30T10:30:00.000Z"),
      T("2026-11-30T10:30:00.000Z"),
    );
    db.prepare("INSERT INTO message VALUES ('m1', 'ses_v1', ?, ?, ?)").run(
      T("2026-11-30T10:31:00.000Z"),
      T("2026-11-30T10:31:00.000Z"),
      JSON.stringify({ role: "user" }),
    );
    db.prepare("INSERT INTO part VALUES ('p1', 'm1', 'ses_v1', 1, 1, ?)").run(
      JSON.stringify(text("from one")),
    );
    db.close();
    const r = await openCodeTranscript.read(query("/work/api"), envFor("linux"));
    expect(r.ok && r.entries[0]?.text).toBe("from one");
  });
});
