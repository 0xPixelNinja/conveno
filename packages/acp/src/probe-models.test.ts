import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeModelMenu } from "./probe-models.js";

const FAKE_AGENT = fileURLToPath(new URL("./fixtures/fake-agent.mjs", import.meta.url));

const OPTIONS = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "sonnet",
    options: [
      { value: "sonnet", name: "Sonnet" },
      { value: "opus", name: "Opus" },
    ],
  },
  {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
];

const probe = (env: Record<string, string>, signal?: AbortSignal) =>
  probeModelMenu({
    ...(signal ? { signal } : {}),
    cli: "claude",
    env: { ...process.env, ...env },
    platform: process.platform,
    home: process.cwd(),
    npxConsent: false,
    timeoutMs: 15_000,
    now: () => new Date("2026-12-03T00:00:00Z"),
    command: { file: process.execPath, args: [FAKE_AGENT] },
  });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const tempDirs: string[] = [];

// Removed here, not at the end of a test, so a failing assertion leaves nothing behind.
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe("probeModelMenu", () => {
  it("reads models and efforts from session/new", async () => {
    const r = await probe({ FAKE_AGENT_MODEL_OPTIONS: JSON.stringify(OPTIONS) });
    expect(r).toEqual({
      ok: true,
      menu: {
        models: [
          { value: "sonnet", name: "Sonnet" },
          { value: "opus", name: "Opus" },
        ],
        efforts: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
        current: { model: "sonnet", effort: "high" },
        at: "2026-12-03T00:00:00.000Z",
      },
    });
  });

  it("returns an empty menu when the CLI offers none", async () => {
    const r = await probe({});
    expect(r.ok && r.menu.models).toEqual([]);
  });

  it("returns the agent's message when it cannot start a session", async () => {
    const r = await probe({ FAKE_AGENT_FAIL_NEW: "1" });
    expect(r).toEqual({ ok: false, message: expect.stringContaining("Authentication required") });
  });

  it("stops the CLI when the signal aborts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe-abort-"));
    tempDirs.push(dir);
    const pidFile = join(dir, "pid");
    const script = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    const ac = new AbortController();
    const started = Date.now();
    const pending = probeModelMenu({
      cli: "claude",
      env: process.env,
      platform: process.platform,
      home: process.cwd(),
      npxConsent: false,
      timeoutMs: 60_000,
      signal: ac.signal,
      command: { file: process.execPath, args: ["-e", script] },
    });
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10_000 });
    const pid = Number(readFileSync(pidFile, "utf8"));
    ac.abort();
    expect(await pending).toEqual({ ok: false, message: "Cancelled." });
    expect(Date.now() - started).toBeLessThan(30_000);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000 });
  });

  it("does not start the CLI when the signal has already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await probe({}, ac.signal);
    expect(r).toEqual({ ok: false, message: "Cancelled." });
  });

  it("says so when the CLI is not installed", async () => {
    const r = await probeModelMenu({
      cli: "claude",
      env: {},
      platform: "linux",
      home: "/",
      npxConsent: false,
      which: () => undefined,
    });
    expect(r).toEqual({ ok: false, message: expect.stringContaining("not installed") });
  });
});
