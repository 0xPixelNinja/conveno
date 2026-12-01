import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationsDir } from "@conveno/adapter-antigravity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunWaker, runSidecar, sendToConversation } from "./sidecar.js";
import { testCtx } from "./test-utils.js";

const CONV = "ec33ebf9-0cba-4100-8142-c61503f6c587";
const SID = "01JABCDEFGHJKMNPQRSTVWXYZ0";
let base: string;

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "conveno-sidecar-"));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function mapSession(id: string, conversationId: string) {
  await mkdir(conversationsDir(base), { recursive: true });
  await writeFile(join(conversationsDir(base), `${id}.json`), JSON.stringify({ conversationId }));
}

describe("sendToConversation", () => {
  it("sends as the user through agentapi", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "" }));
    expect(await sendToConversation({ exec, env: {}, platform: "linux" }, CONV, "hello")).toBe(
      true,
    );
    expect(exec).toHaveBeenCalledWith("agentapi", ["send-message", "--as-user", CONV, "hello"]);
  });
  it("falls back to agy agentapi when agentapi is not on the path", async () => {
    const exec = vi.fn(async (cmd: string) => {
      if (cmd === "agentapi") throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { code: 0, stdout: "" };
    });
    expect(await sendToConversation({ exec, env: {}, platform: "linux" }, CONV, "hi")).toBe(true);
    expect(exec).toHaveBeenLastCalledWith("agy", [
      "agentapi",
      "send-message",
      "--as-user",
      CONV,
      "hi",
    ]);
  });
  it("runs the exe Antigravity names with its agentapi subcommand, and nothing else", async () => {
    const exec = vi.fn(async () => ({ code: 1, stdout: "" }));
    const env = { ANTIGRAVITY_AGENTAPI_EXE: "/opt/agy/agy" };
    expect(await sendToConversation({ exec, env, platform: "linux" }, CONV, "hi")).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith("/opt/agy/agy", [
      "agentapi",
      "send-message",
      "--as-user",
      CONV,
      "hi",
    ]);
  });
});

describe("sendToConversation failures", () => {
  it("does not fall through to agy on a timeout", async () => {
    const exec = vi.fn(async () => {
      throw new Error("timed out");
    });
    expect(await sendToConversation({ exec, env: {}, platform: "linux" }, CONV, "hi")).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it("does not fall through to agy on a non-zero exit", async () => {
    const exec = vi.fn(async () => ({ code: 1, stdout: "" }));
    expect(await sendToConversation({ exec, env: {}, platform: "linux" }, CONV, "hi")).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
  });
  it("runs agy.exe agentapi on Windows, with the text as one argument", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "" }));
    const env = { ANTIGRAVITY_AGENTAPI_EXE: "C:\\Users\\me\\agy\\agy.exe" };
    const text = 'x" & calc & "';
    expect(await sendToConversation({ exec, env, platform: "win32" }, CONV, text)).toBe(true);
    expect(exec).toHaveBeenCalledWith("C:\\Users\\me\\agy\\agy.exe", [
      "agentapi",
      "send-message",
      "--as-user",
      CONV,
      text,
    ]);
  });
  it("runs nothing on Windows without a real exe", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "" }));
    const win = { exec, platform: "win32" as const };
    expect(await sendToConversation({ ...win, env: {} }, CONV, 'x" & calc & "')).toBe(false);
    const env = { ANTIGRAVITY_AGENTAPI_EXE: "C:/agy/agentapi.bat" };
    expect(await sendToConversation({ ...win, env }, CONV, "hi")).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });
});

describe("runSidecar", () => {
  const session = (id: string, status = "idle") => ({ id, status });

  it("refuses an unknown sidecar", async () => {
    const ctx = await testCtx();
    expect(await runSidecar(ctx, ["nope"])).toBe(2);
  });

  it("runs the waker for a mapped session, injects through agentapi, and stops it when the session leaves", async () => {
    await mapSession(SID, CONV);
    await mapSession("01JUNMAPPEDXXXXXXXXXXXXXX", "not a uuid");
    const exec = vi.fn(async () => ({ code: 0, stdout: "" }));
    const ctx = await testCtx({ exec });
    let sessions = [
      session(SID),
      session("01JUNMAPPEDXXXXXXXXXXXXXX"),
      session("01JOFFLINEXXXXXXXXXXXXXXX", "offline"),
    ];
    const client = {
      "session.list": vi.fn(async () => ({ sessions })),
      close: vi.fn(async () => undefined),
    };
    ctx.connect = (async () => client) as never;
    const started: string[] = [];
    let aborted = false;
    let result: boolean | undefined;
    const runWaker: RunWaker = async ({ sessionId, inject, signal }) => {
      started.push(sessionId);
      result = await inject("framed text", [], {
        messages: [],
        text: "framed text",
        remaining: 0,
        orchestrator: null,
      });
      await new Promise<void>((r) =>
        signal?.addEventListener("abort", () => {
          aborted = true;
          r();
        }),
      );
      return "aborted";
    };
    const stop = new AbortController();
    const done = runSidecar(ctx, ["antigravity"], {
      runWaker,
      pollMs: 10,
      signal: stop.signal,
      conversationsBase: base,
    });
    await vi.waitFor(() => expect(started).toEqual([SID]));
    expect(result).toBe(true);
    expect(exec).toHaveBeenCalledWith("agentapi", [
      "send-message",
      "--as-user",
      CONV,
      "framed text",
    ]);
    sessions = [];
    await vi.waitFor(() => expect(aborted).toBe(true));
    stop.abort();
    expect(await done).toBe(0);
    expect(started).toEqual([SID]);
  });

  it("keeps looking when the daemon is not up yet", async () => {
    await mapSession(SID, CONV);
    const ctx = await testCtx();
    let tries = 0;
    const client = {
      "session.list": async () => ({ sessions: [{ id: SID, status: "idle" }] }),
      close: async () => undefined,
    };
    ctx.connect = (async () => {
      if (++tries < 3) throw new Error("no daemon");
      return client;
    }) as never;
    const started: string[] = [];
    const stop = new AbortController();
    const runWaker: RunWaker = async ({ sessionId }) => {
      started.push(sessionId);
      return "superseded";
    };
    const done = runSidecar(ctx, ["antigravity"], {
      runWaker,
      pollMs: 5,
      signal: stop.signal,
      conversationsBase: base,
    });
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(0));
    stop.abort();
    await done;
    expect(tries).toBeGreaterThanOrEqual(3);
  });

  it("gives each waker its own connection", async () => {
    const A = "01JAAAAAAAAAAAAAAAAAAAAAAA";
    const B = "01JBBBBBBBBBBBBBBBBBBBBBBB";
    await mapSession(A, CONV);
    await mapSession(B, "11111111-2222-4333-8444-555555555555");
    const ctx = await testCtx();
    const mk = () => ({
      "session.list": async () => ({ sessions: [session(A), session(B)] }),
      close: async () => undefined,
    });
    ctx.connect = (async () => mk()) as never;
    const clients = new Set<unknown>();
    const stop = new AbortController();
    const runWaker: RunWaker = async ({ client, signal }) => {
      clients.add(client);
      await new Promise<void>((r) => signal?.addEventListener("abort", () => r()));
      return "aborted";
    };
    const done = runSidecar(ctx, ["antigravity"], {
      runWaker,
      pollMs: 10,
      signal: stop.signal,
      conversationsBase: base,
    });
    await vi.waitFor(() => expect(clients.size).toBe(2));
    stop.abort();
    await done;
  });
});
