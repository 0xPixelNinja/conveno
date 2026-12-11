import { connect } from "@conveno/client";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { startTestDaemon, type TestCtx, testCtx } from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

/** A daemon with one online session and two that have gone away. */
async function withSessions(run: (c: TestCtx) => Promise<void>): Promise<void> {
  const c = await testCtx();
  ctxs.push(c);
  const d = await startTestDaemon(c);
  const client = await connect({
    kind: "mcp",
    dataDir: c.dataDir,
    socketPath: c.socketPath as string,
    autoStart: false,
  });
  try {
    const reg = (cwd: string) =>
      client["session.register"]({ cli: "claude", cwd, repo: { root: cwd } } as never);
    await reg("/work/live");
    const gone1 = await reg("/work/old-1");
    const gone2 = await reg("/work/old-2");
    await client["session.unregister"]({ sessionId: gone1.session.id });
    await client["session.unregister"]({ sessionId: gone2.session.id });
    await run(c);
  } finally {
    await client.close();
    await d.stop();
  }
}

describe("status and offline sessions", () => {
  it("lists only online sessions", async () => {
    await withSessions(async (c) => {
      expect(await main(["status"], c)).toBe(0);
      const out = c.outText();
      expect(out).toContain("claude@live-1");
      expect(out).not.toContain("old-1");
      expect(out).not.toContain("old-2");
      expect(out).toContain("1 session in 1 project");
    });
  });

  it("says away for a session whose process left while its tool still runs", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const r = await client["session.register"]({
        cli: "claude",
        cwd: "/work/away",
        repo: { root: "/work/away" },
        pid: 999_999,
        hostPid: process.pid,
      } as never);
      await client["session.unregister"]({ sessionId: r.session.id, pid: 999_999 });
      expect(await main(["status"], c)).toBe(0);
      expect(c.outText()).toMatch(/claude@away-1\s+Claude Code\s+away/);
    } finally {
      await client.close();
      await d.stop();
    }
  });

  it("says who started a helper, and who started a window", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const main1 = await client["session.register"]({
        cli: "claude",
        cwd: "/work/a",
        name: "main",
      });
      const startedBy = main1.session.id;
      await client["session.register"]({
        cli: "claude",
        cwd: "/work/a",
        name: "worker",
        spawned: true,
        acp: true,
        startedBy,
      });
      await client["session.register"]({
        cli: "claude",
        cwd: "/work/a",
        name: "window",
        spawned: true,
        startedBy,
      });
      await client["session.register"]({
        cli: "claude",
        cwd: "/work/a",
        name: "alone",
        spawned: true,
        acp: true,
      });
      await client["session.register"]({ cli: "claude", cwd: "/work/a", name: "plain" });
      expect(await main(["status"], c)).toBe(0);
      const lines = c.outText().split("\n");
      expect(lines.find((l) => l.includes("worker"))).toContain("helper · started by main");
      expect(lines.find((l) => l.includes("window"))).toContain("started by main");
      expect(lines.find((l) => l.includes("window"))).not.toContain("helper");
      expect(lines.find((l) => l.includes("alone"))).toContain("helper · started by you");
      expect(lines.find((l) => l.includes("plain"))).not.toContain("started by");
    } finally {
      await client.close();
      await d.stop();
    }
  });

  it("shows a helper's model after the tool name", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      await client["session.register"]({
        cli: "claude",
        cwd: "/work/a",
        name: "worker",
        spawned: true,
        model: "sonnet · high",
      });
      expect(await main(["status"], c)).toBe(0);
      const line = c
        .outText()
        .split("\n")
        .find((l) => l.includes("worker"));
      expect(line).toContain("· sonnet · high");
    } finally {
      await client.close();
      await d.stop();
    }
  });

  it("says so when no session is online", async () => {
    const c = await testCtx();
    ctxs.push(c);
    const d = await startTestDaemon(c);
    const client = await connect({
      kind: "mcp",
      dataDir: c.dataDir,
      socketPath: c.socketPath as string,
      autoStart: false,
    });
    try {
      const a = await client["session.register"]({ cli: "claude", cwd: "/work/x" } as never);
      await client["session.unregister"]({ sessionId: a.session.id });
      expect(await main(["status"], c)).toBe(0);
      expect(c.outText()).toContain("No sessions yet");
    } finally {
      await client.close();
      await d.stop();
    }
  });
});
