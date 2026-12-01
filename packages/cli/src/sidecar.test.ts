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
    expect(await sendToConversation({ exec, env: {} }, CONV, "hello")).toBe(true);
    expect(exec).toHaveBeenCalledWith("agentapi", ["send-message", "--as-user", CONV, "hello"]);
  });
  it("falls back to agy agentapi when agentapi is not on the path", async () => {
    const exec = vi.fn(async (cmd: string) => {
      if (cmd === "agentapi") throw new Error("ENOENT");
      return { code: 0, stdout: "" };
    });
    expect(await sendToConversation({ exec, env: {} }, CONV, "hi")).toBe(true);
    expect(exec).toHaveBeenLastCalledWith("agy", [
      "agentapi",
      "send-message",
      "--as-user",
      CONV,
      "hi",
    ]);
  });
  it("uses the exe Antigravity names, and nothing else, on Windows", async () => {
    const exec = vi.fn(async () => ({ code: 1, stdout: "" }));
    const env = { ANTIGRAVITY_AGENTAPI_EXE: "C:/agy/agentapi.exe" };
    expect(await sendToConversation({ exec, env }, CONV, "hi")).toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledWith("C:/agy/agentapi.exe", [
      "send-message",
      "--as-user",
      CONV,
      "hi",
    ]);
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
    expect(tries).toBe(3);
  });
});
