import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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

const probe = (env: Record<string, string>) =>
  probeModelMenu({
    cli: "claude",
    env: { ...process.env, ...env },
    platform: process.platform,
    home: process.cwd(),
    npxConsent: false,
    timeoutMs: 15_000,
    now: () => new Date("2026-12-03T00:00:00Z"),
    command: { file: process.execPath, args: [FAKE_AGENT] },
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
