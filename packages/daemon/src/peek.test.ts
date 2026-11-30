import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clientProof,
  daemonProof,
  newAuthNonce,
  type TranscriptEntry,
  type TranscriptQuery,
  type TranscriptReader,
  unsupportedTranscript,
} from "@conveno/core";
import { PROTOCOL_VERSION, RpcErrorCode } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { PEEK_TURN_MAX_CHARS, preparePeek, stripControl } from "./peek.js";
import { type Harness, type RawClient, register, startHarness } from "./test-utils.js";

// Built at run time so the repository holds no token-looking literal.
const FAKE_GH = `ghp_${"aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0hJ3lO6"}`;

const queries: TranscriptQuery[] = [];
let entries: TranscriptEntry[] = [];
let more = false;
const reader: TranscriptReader = {
  read: async (q) => {
    queries.push(q);
    return { ok: true, entries, more };
  },
};

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
  queries.length = 0;
  entries = [];
  more = false;
});

const start = async (): Promise<{ h: Harness; c: RawClient }> => {
  h = await startHarness({
    transcripts: {
      claude: reader,
      codex: reader,
      cursor: unsupportedTranscript("cursor", "not documented"),
    },
  });
  return { h, c: await h.authed() };
};

const logText = (hh: Harness): string => {
  try {
    return readFileSync(join(hh.dir, "logs", "daemon.log"), "utf8");
  } catch {
    return "";
  }
};

describe("session.peek", () => {
  it("returns the turns of another session, redacted, and logs who peeked", async () => {
    const { h: hh, c } = await start();
    const a = (await register(c, { name: "asker", hostPid: 7001 })).session;
    const b = (await register(c, { name: "worker", hostPid: 7002, cli: "codex" })).session;
    entries = [
      { role: "user", text: "deploy it", at: "2026-11-27T09:00:01.000Z" },
      { role: "assistant", text: `I used ${FAKE_GH} and DB_PASSWORD=hunter2hunter2` },
    ];
    const r = await c.call("session.peek", { sessionId: a.id, target: "worker", lastTurns: 5 });
    expect(r.redacted).toBe(true);
    expect(r.session).toEqual({ id: b.id, name: "worker", cli: "codex" });
    expect(r.turns[0]).toEqual({ role: "user", text: "deploy it", at: "2026-11-27T09:00:01.000Z" });
    expect(r.turns[1]?.text).toBe(
      "I used [redacted:github-token] and DB_PASSWORD=[redacted:secret-assignment]",
    );
    expect(r.turns[1]?.text).not.toContain(FAKE_GH);
    expect(r.redactions).toBe(2);
    expect(queries[0]).toMatchObject({ cwd: b.cwd, lastTurns: 5, hostPid: 7002 });
    const log = logText(hh);
    expect(log).toContain(
      `peek: asker (${a.id}) -> worker (${b.id}, codex), 2 turns, 2 redactions`,
    );
    expect(log).not.toContain("deploy it");
    expect(log).not.toContain("hunter2");
  });

  it("a person using the conveno command may peek without a session", async () => {
    const { h: hh, c } = await start();
    await register(c, { name: "worker", hostPid: 7002 });
    entries = [{ role: "user", text: "hi" }];
    const r = await c.call("session.peek", { target: "worker" });
    expect(r.turns).toHaveLength(1);
    expect(logText(hh)).toContain("peek: the conveno command -> worker");
  });

  it("an MCP client must name its own session", async () => {
    const { h: hh } = await start();
    const mcp = await hh.client();
    const nonce = newAuthNonce();
    const hello = await mcp.call("hello", {
      protocolVersion: PROTOCOL_VERSION,
      client: "mcp",
      nonce,
    });
    expect(hello.proof).toBe(daemonProof(hh.token(), nonce));
    await mcp.call("auth", { proof: clientProof(hh.token(), hello.challenge) });
    const c = await hh.authed();
    await register(c, { name: "worker", hostPid: 7002 });
    const r = await mcp.rpc("session.peek", { target: "worker" });
    expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
    expect(queries).toHaveLength(0);
  });

  it("refuses when the owner turned peek off, and says so in the log", async () => {
    const { h: hh, c } = await start();
    const a = (await register(c, { name: "asker", hostPid: 7001 })).session;
    await register(c, { name: "worker", hostPid: 7002 });
    const off = await c.call("session.setPeekable", { session: "worker", peekable: false });
    expect(off.sessions).toEqual([expect.objectContaining({ name: "worker", peekable: false })]);
    const r = await c.rpc("session.peek", { sessionId: a.id, target: "worker" });
    expect(r.error?.code).toBe(RpcErrorCode.PermissionRequired);
    expect(r.error?.message).toContain("conveno peek on worker");
    expect(queries).toHaveLength(0);
    expect(logText(hh)).toContain("peek refused, peek is off: asker");
    const list = await c.call("session.list", {});
    expect(list.sessions.find((s) => s.name === "worker")?.peekable).toBe(false);
    expect(list.sessions.find((s) => s.name === "asker")?.peekable).toBeUndefined();

    await c.call("session.setPeekable", { session: "worker", peekable: true });
    entries = [{ role: "user", text: "back on" }];
    expect(
      (await c.call("session.peek", { sessionId: a.id, target: "worker" })).turns,
    ).toHaveLength(1);
  });

  it("setPeekable without a session switches every online session", async () => {
    const { c } = await start();
    await register(c, { name: "one", hostPid: 7001 });
    await register(c, { name: "two", hostPid: 7002 });
    const r = await c.call("session.setPeekable", { peekable: false });
    expect(r.sessions.map((s) => s.name).sort()).toEqual(["one", "two"]);
    const missing = await c.rpc("session.setPeekable", { session: "nobody", peekable: false });
    expect(missing.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("stores the CLI session id and transcript path a hook reports, by host pid", async () => {
    const { c } = await start();
    const a = (await register(c, { name: "asker", hostPid: 7001 })).session;
    await register(c, { name: "worker", hostPid: 7002 });
    const path = join(h?.dir ?? "", "t.jsonl");
    expect(
      await c.call("session.setCliInfo", {
        pid: 7002,
        cliSessionId: "abc-1",
        transcriptPath: path,
      }),
    ).toEqual({ updated: true });
    expect(await c.call("session.setCliInfo", { pid: 9999, cliSessionId: "x" })).toEqual({
      updated: false,
    });
    await c.call("session.peek", { sessionId: a.id, target: "worker" });
    expect(queries[0]).toMatchObject({ cliSessionId: "abc-1", transcriptPath: path });
    // A new conversation (a new CLI session id with no file) drops the old file.
    await c.call("session.setCliInfo", { pid: 7002, cliSessionId: "abc-2" });
    await c.call("session.peek", { sessionId: a.id, target: "worker" });
    expect(queries[1]?.cliSessionId).toBe("abc-2");
    expect(queries[1]?.transcriptPath).toBeUndefined();
  });

  it("says peek is not supported for a CLI with no reader", async () => {
    const { c } = await start();
    const a = (await register(c, { name: "asker", hostPid: 7001 })).session;
    await register(c, { name: "curs", hostPid: 7002, cli: "cursor" });
    await register(c, { name: "agy", hostPid: 7003, cli: "antigravity" });
    for (const target of ["curs", "agy"]) {
      const r = await c.rpc("session.peek", { sessionId: a.id, target });
      expect(r.error?.code).toBe(RpcErrorCode.InvalidParams);
      expect(r.error?.message).toMatch(/^peek not supported for (cursor|antigravity) yet/);
    }
  });

  it("answers not found when the reader finds no transcript", async () => {
    h = await startHarness({
      transcripts: {
        claude: {
          read: async () => ({ ok: false, reason: "not_found", message: "No transcript here." }),
        },
      },
    });
    const c = await h.authed();
    await register(c, { name: "worker", hostPid: 7002 });
    const r = await c.rpc("session.peek", { target: "worker" });
    expect(r.error).toMatchObject({ code: RpcErrorCode.NotFound, message: "No transcript here." });
  });

  it("answers for an unknown session like send does", async () => {
    const { c } = await start();
    const r = await c.rpc("session.peek", { target: "nobody" });
    expect(r.error?.code).toBe(RpcErrorCode.NotFound);
  });

  it("clips to maxChars, keeps the newest turns and says it truncated", async () => {
    const { c } = await start();
    await register(c, { name: "worker", hostPid: 7002 });
    entries = Array.from({ length: 6 }, (_, i) => ({
      role: "assistant" as const,
      text: `turn ${i} ${"x".repeat(90)}`,
    }));
    const r = await c.call("session.peek", { target: "worker", lastTurns: 6, maxChars: 300 });
    expect(r.turns.map((t) => t.text.slice(0, 6))).toEqual(["turn 3", "turn 4", "turn 5"]);
    expect(r.truncated).toBe(true);
  });

  it("lists a new session without a peekable flag, since peek is on", async () => {
    const { c } = await start();
    const s = (await register(c, { name: "worker", hostPid: 7002 })).session;
    expect(s.peekable).toBeUndefined();
  });
});

describe("preparePeek", () => {
  it("redacts before it clips, so a cut never leaves half a secret", () => {
    const long = `${"word ".repeat(1000)}${FAKE_GH} tail`;
    const out = preparePeek([{ role: "tool", text: long }], false, 10_000);
    expect(out.turns[0]?.text).not.toContain("ghp_");
    expect(out.redactions).toBe(1);
    expect(out.truncated).toBe(true);
    expect(out.turns[0]?.text.length).toBeLessThanOrEqual(PEEK_TURN_MAX_CHARS);
    expect(out.turns[0]?.text.endsWith("[clipped]")).toBe(true);
  });

  it("passes `more` through as truncated", () => {
    expect(preparePeek([{ role: "user", text: "hi" }], true, 1000).truncated).toBe(true);
    expect(preparePeek([{ role: "user", text: "hi" }], false, 1000).truncated).toBe(false);
  });

  it("strips terminal escapes and direction marks but keeps newlines and tabs", () => {
    expect(stripControl("a\u001b[31mred\u001b[0m\tb\nc\u202ed\u200be")).toBe("a[31mred[0m\tb\ncde");
  });

  it("handles an empty transcript", () => {
    expect(preparePeek([], false, 1000)).toEqual({ turns: [], truncated: false, redactions: 0 });
  });
});
