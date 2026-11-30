import { mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptEnv } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "./index.js";
import { messageEntries, openCodeDatabases, openCodeTranscript } from "./transcript.js";

let home: string;
let env: TranscriptEnv;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "cv-opencode-"));
  env = { home, platform: "linux", env: {} };
});
afterEach(() => rm(home, { recursive: true, force: true }));

const START = "2026-11-30T10:00:00.000Z";
const T = (iso: string) => Date.parse(iso);

type Fixture = {
  sessions: { id: string; directory: string; parent?: string; updated: string }[];
  messages: {
    id: string;
    session: string;
    created: string;
    role: string;
    parts: Record<string, unknown>[];
  }[];
};

/** A database with the tables and columns OpenCode's session code uses (reference packages/core/src/session/sql.ts). */
async function makeDb(path: string, fx: Fixture) {
  await mkdir(join(path, ".."), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous = OFF; BEGIN");
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, directory TEXT NOT NULL, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
  `);
  for (const s of fx.sessions) {
    db.prepare("INSERT INTO session VALUES (?, 'p', ?, ?, 't', ?, ?)").run(
      s.id,
      s.parent ?? null,
      s.directory,
      T(s.updated),
      T(s.updated),
    );
  }
  let partSeq = 0;
  for (const m of fx.messages) {
    db.prepare("INSERT INTO message VALUES (?, ?, ?, ?, ?)").run(
      m.id,
      m.session,
      T(m.created),
      T(m.created),
      JSON.stringify({ role: m.role, time: { created: T(m.created) } }),
    );
    for (const p of m.parts) {
      db.prepare("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
        `prt_${String(partSeq++).padStart(4, "0")}`,
        m.id,
        m.session,
        T(m.created),
        T(m.created),
        JSON.stringify(p),
      );
    }
  }
  db.exec("COMMIT");
  db.close();
}

const dbPath = () => join(home, ".local", "share", "opencode", "opencode.db");
const text = (t: string, extra: Record<string, unknown> = {}) => ({
  type: "text",
  text: t,
  ...extra,
});

describe("messageEntries", () => {
  it("maps text and tool parts and skips reasoning and synthetic text", () => {
    const out = messageEntries("assistant", T("2026-11-30T10:05:00.000Z"), [
      { type: "reasoning", text: "thinking" },
      text("Checking.", {}),
      text("<reminder>", { synthetic: true }),
      {
        type: "tool",
        tool: "bash",
        state: { status: "completed", input: { command: "ls" }, output: "a.txt" },
      },
      {
        type: "tool",
        tool: "read",
        state: { status: "error", input: { path: "x" }, error: "missing" },
      },
      { type: "step-start" },
    ]);
    expect(out.map((e) => [e.role, e.text])).toEqual([
      ["assistant", "Checking."],
      ["tool", 'bash {"command":"ls"}'],
      ["tool", "a.txt"],
      ["tool", 'read {"path":"x"}'],
      ["tool", "missing"],
    ]);
    expect(out[0]?.at).toBe("2026-11-30T10:05:00.000Z");
  });

  it("ignores roles other than user and assistant", () => {
    expect(messageEntries("system", 0, [text("x")])).toEqual([]);
  });
});

describe("openCodeTranscript.read", () => {
  const fx: Fixture = {
    sessions: [
      { id: "ses_new", directory: "/work/api", updated: "2026-11-30T10:30:00.000Z" },
      { id: "ses_old", directory: "/work/api", updated: "2026-11-01T10:30:00.000Z" },
      { id: "ses_other", directory: "/work/web", updated: "2026-11-30T10:40:00.000Z" },
      {
        id: "ses_child",
        directory: "/work/api",
        parent: "ses_new",
        updated: "2026-11-30T10:50:00.000Z",
      },
    ],
    messages: [
      {
        id: "msg_1",
        session: "ses_new",
        created: "2026-11-30T10:01:00.000Z",
        role: "user",
        parts: [text("add a test")],
      },
      {
        id: "msg_2",
        session: "ses_new",
        created: "2026-11-30T10:02:00.000Z",
        role: "assistant",
        parts: [
          text("Adding it."),
          {
            type: "tool",
            tool: "write",
            state: { status: "completed", input: { file: "a.test.ts" }, output: "ok" },
          },
        ],
      },
      {
        id: "msg_3",
        session: "ses_new",
        created: "2026-11-30T10:03:00.000Z",
        role: "user",
        parts: [text("thanks")],
      },
      {
        id: "msg_c",
        session: "ses_child",
        created: "2026-11-30T10:04:00.000Z",
        role: "user",
        parts: [text("sub task")],
      },
      {
        id: "msg_w",
        session: "ses_other",
        created: "2026-11-30T10:04:00.000Z",
        role: "user",
        parts: [text("web")],
      },
    ],
  };

  it("finds the top-level session for the directory and returns the last entries in order", async () => {
    await makeDb(dbPath(), fx);
    const r = await openCodeTranscript.read(
      { cwd: "/work/api", startedAt: START, lastTurns: 3 },
      env,
    );
    if (!r.ok) throw new Error(r.message);
    expect(r.entries.map((e) => e.text)).toEqual(
      ["Adding it.", 'write {"file":"a.test.ts"}', "ok", "thanks"].slice(-3),
    );
    expect(r.more).toBe(true);
    const all = await openCodeTranscript.read(
      { cwd: "/work/api", startedAt: START, lastTurns: 50 },
      env,
    );
    if (all.ok) {
      expect(all.entries.map((e) => e.role)).toEqual(["user", "assistant", "tool", "tool", "user"]);
      expect(all.more).toBe(false);
    }
  });

  it("uses the session id when a hook reported one, and never the other directory", async () => {
    await makeDb(dbPath(), fx);
    const r = await openCodeTranscript.read(
      { cwd: "/work/api", cliSessionId: "ses_other", startedAt: START, lastTurns: 5 },
      env,
    );
    if (r.ok) expect(r.entries.map((e) => e.text)).toEqual(["web"]);
    else throw new Error(r.message);
  });

  it("ignores sessions last updated before this one started", async () => {
    await makeDb(dbPath(), { sessions: [fx.sessions[1] as never], messages: [] });
    const r = await openCodeTranscript.read(
      { cwd: "/work/api", startedAt: START, lastTurns: 5 },
      env,
    );
    expect(r).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("compares Windows directories ignoring case and slashes", async () => {
    await makeDb(dbPath(), {
      sessions: [{ id: "ses_w", directory: "C:/Work/Api", updated: "2026-11-30T10:30:00.000Z" }],
      messages: [
        {
          id: "msg_w",
          session: "ses_w",
          created: "2026-11-30T10:31:00.000Z",
          role: "user",
          parts: [text("win")],
        },
      ],
    });
    const r = await openCodeTranscript.read(
      { cwd: "c:\\work\\api\\", startedAt: START, lastTurns: 5 },
      { ...env, platform: "win32" },
    );
    if (r.ok) expect(r.entries[0]?.text).toBe("win");
    else throw new Error(r.message);
  });

  it("honours XDG_DATA_HOME and OPENCODE_DB", async () => {
    const xdg = join(home, "xdg");
    await makeDb(join(xdg, "opencode", "opencode.db"), fx);
    const viaXdg = await openCodeDatabases({ ...env, env: { XDG_DATA_HOME: xdg } });
    expect(viaXdg).toEqual([join(xdg, "opencode", "opencode.db")]);
    const custom = join(home, "x", "mine.db");
    expect(await openCodeDatabases({ ...env, env: { OPENCODE_DB: custom } })).toEqual([custom]);
  });

  it("tries a channel database when the main one has no match", async () => {
    await makeDb(join(home, ".local", "share", "opencode", "opencode-dev.db"), fx);
    await makeDb(dbPath(), { sessions: [], messages: [] });
    await utimes(dbPath(), new Date("2026-11-30T11:00:00Z"), new Date("2026-11-30T11:00:00Z"));
    const r = await openCodeTranscript.read(
      { cwd: "/work/api", startedAt: START, lastTurns: 2 },
      env,
    );
    expect(r.ok).toBe(true);
  });

  it("answers not_found when there is no database or it is not one", async () => {
    expect(
      await openCodeTranscript.read({ cwd: "/x", startedAt: START, lastTurns: 2 }, env),
    ).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    await mkdir(join(dbPath(), ".."), { recursive: true });
    const { writeFile } = await import("node:fs/promises");
    await writeFile(dbPath(), "not a database");
    expect(
      await openCodeTranscript.read({ cwd: "/x", startedAt: START, lastTurns: 2 }, env),
    ).toMatchObject({
      ok: false,
    });
  });

  it("is the adapter's transcript capability", () => {
    expect(opencodeAdapter.transcript).toBe(openCodeTranscript);
  });
});
