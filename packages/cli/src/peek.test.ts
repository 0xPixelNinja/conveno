import { connect } from "@conveno/client";
import { type DaemonHandle, startDaemon } from "@conveno/daemon";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { FIXED_NOW, type TestCtx, testCtx } from "./test-utils.js";

beforeAll(() => {
  process.env.TZ = "UTC";
});

const FAKE_TOKEN = `ghp_${"aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0hJ3lO6"}`;

const ctxs: TestCtx[] = [];
const daemons: DaemonHandle[] = [];
afterEach(async () => {
  for (const d of daemons.splice(0)) await d.close();
  for (const c of ctxs.splice(0)) await c.cleanup();
});

/** A daemon whose Claude reader returns two fixed turns, and one registered Claude session. */
async function fixture(): Promise<TestCtx> {
  const c = await testCtx();
  ctxs.push(c);
  daemons.push(
    await startDaemon({
      dataDir: c.dataDir,
      ...(c.socketPath ? { socketPath: c.socketPath } : {}),
      idleExitMs: Number.POSITIVE_INFINITY,
      now: () => FIXED_NOW,
      sweepIntervalMs: 3_600_000,
      pathExists: () => true,
      transcripts: {
        claude: {
          read: async () => ({
            ok: true,
            more: true,
            entries: [
              { role: "user", text: "deploy", at: "2026-11-27T14:00:00.000Z" },
              { role: "assistant", text: `key ${FAKE_TOKEN}\nsecond line` },
            ],
          }),
        },
      },
    }),
  );
  const client = await connect({
    kind: "mcp",
    dataDir: c.dataDir,
    socketPath: c.socketPath as string,
    autoStart: false,
  });
  try {
    await client["session.register"]({
      cli: "claude",
      cwd: "/work/api",
      repo: { root: "/work/api" },
    });
    await client["session.register"]({
      cli: "cursor",
      cwd: "/work/ui",
      repo: { root: "/work/ui" },
    });
  } finally {
    await client.close();
  }
  return c;
}

describe("conveno peek", () => {
  it("prints the turns, redacted", async () => {
    const c = await fixture();
    expect(await main(["peek", "claude@api-1"], c)).toBe(0);
    const out = c.outText();
    expect(out).toContain("claude@api-1");
    expect(out).toContain("secrets redacted");
    expect(out).toContain("user 2026-11-27 14:00:00\n  deploy");
    expect(out).toContain("[redacted:github-token]");
    expect(out).toContain("\n  second line");
    expect(out).not.toContain(FAKE_TOKEN);
    expect(out).toContain("Earlier turns, or long text, are left out.");
  });

  it("--raw-json prints the daemon's answer", async () => {
    const c = await fixture();
    expect(await main(["peek", "claude@api-1", "--raw-json", "-n", "2"], c)).toBe(0);
    const json = JSON.parse(c.outText()) as { redacted: boolean; turns: { text: string }[] };
    expect(json.redacted).toBe(true);
    expect(json.turns).toHaveLength(2);
    expect(c.outText()).not.toContain(FAKE_TOKEN);
  });

  it("off stops peeking and on allows it again", async () => {
    const c = await fixture();
    expect(await main(["peek", "off", "claude@api-1"], c)).toBe(0);
    expect(c.outText()).toContain("Peek is off for 1 session: claude@api-1");
    expect(await main(["peek", "claude@api-1"], c)).toBe(1);
    expect(c.errText()).toContain("Peek is turned off for that session");
    expect(c.errText()).toContain("conveno peek on claude@api-1");
    expect(await main(["peek", "on", "claude@api-1"], c)).toBe(0);
    expect(await main(["peek", "claude@api-1"], c)).toBe(0);
  });

  it("off with no session covers every online session", async () => {
    const c = await fixture();
    expect(await main(["peek", "off"], c)).toBe(0);
    expect(c.outText()).toContain("Peek is off for 2 sessions");
  });

  it("says plainly when peek is not supported for the CLI", async () => {
    const c = await fixture();
    expect(await main(["peek", "cursor@ui-1"], c)).toBe(1);
    expect(c.errText()).toContain("peek not supported for cursor yet");
  });

  it("reports an unknown session", async () => {
    const c = await fixture();
    expect(await main(["peek", "nobody"], c)).toBe(1);
    expect(c.errText()).toContain('No session named "nobody"');
  });

  it("checks its arguments", async () => {
    const c = await fixture();
    expect(await main(["peek"], c)).toBe(2);
    expect(await main(["peek", "Bad Name"], c)).toBe(2);
    expect(await main(["peek", "claude@api-1", "-n", "0"], c)).toBe(2);
    expect(await main(["peek", "claude@api-1", "-n", "51"], c)).toBe(2);
    expect(await main(["peek", "claude@api-1", "-n", "x"], c)).toBe(2);
    expect(c.errText()).toContain("e_usage");
  });

  it("explains when the daemon is not running", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["peek", "claude@api-1"], c)).toBe(1);
    expect(c.errText()).toContain("Conveno's background service is not running");
  });

  it("has help text that says redaction cannot be turned off", async () => {
    const c = await testCtx();
    ctxs.push(c);
    expect(await main(["peek", "--help"], c)).toBe(0);
    expect(c.outText()).toContain("Redaction cannot be turned off");
  });
});
