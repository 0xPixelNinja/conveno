import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConfigChange } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeAdapter, seed, type TestCtx, testCtx } from "../test-utils.js";
import {
  applyFix,
  checkFromRow,
  getExtras,
  healthFrom,
  loadSetup,
  parseFixId,
  planFix,
  setHelpers,
  setNotify,
} from "./setup-data.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const change = (
  path: string,
  component: ConfigChange["component"],
  kind: ConfigChange["kind"],
  before: string | null = null,
): ConfigChange => ({
  component,
  kind,
  path,
  before,
  after: "after\n",
  description: `Change ${component}`,
});

async function make(
  plan: (path: string) => ConfigChange[],
  over: Parameters<typeof fakeAdapter>[0] = {},
) {
  const c = await testCtx();
  ctxs.push(c);
  const file = join(c.home, "cfg.txt");
  c.adapters = [
    fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      deliveryTier: "next_turn",
      plan: async () => plan(file),
      ...over,
    }),
  ];
  return { c, file };
}

describe("loadSetup", () => {
  it("is ready when nothing is left to change", async () => {
    const { c } = await make(() => []);
    const s = await loadSetup(c);
    expect(s.clis).toEqual([{ cli: "codex", label: "Codex", version: "1.0.0", status: "ready" }]);
    expect(s.health.map((h) => h.text)).toEqual([
      "Conveno is not running yet. It starts with your first session.",
      "1 of 1 CLIs ready",
      "Up to date",
    ]);
  });

  it("is not set up when every part is missing", async () => {
    const { c } = await make((f) => [change(f, "mcp", "add"), change(f, "hooks", "add")]);
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-set-up", note: "press ⏎ to fix" });
    expect(s.health).toContainEqual({
      level: "warn",
      text: "Codex is not set up yet",
      fixId: "init:codex",
    });
  });

  it("needs an update when the config is from an older version, or only partly there", async () => {
    const old = await make((f) => [change(f, "hooks", "update", "x")]);
    expect((await loadSetup(old.c)).clis[0]?.status).toBe("needs-update");
    const part = await make((f) => [change(f, "hooks", "add")]);
    expect((await loadSetup(part.c)).clis[0]?.status).toBe("needs-update");
    const s = await loadSetup(old.c);
    expect(s.health).toContainEqual({
      level: "warn",
      text: "Codex needs an update",
      fixId: "init:codex",
    });
  });

  it("says not installed with a way forward", async () => {
    const { c } = await make(() => [], {
      detect: async () => ({ installed: false, configPaths: [] }),
    });
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-installed", note: "install it, then press g" });
    expect(s.health.map((h) => h.text)).toContain("No supported CLI found on this machine");
  });

  it("is blocked when the config cannot be read", async () => {
    const { c } = await make(() => {
      throw new Error("bad toml");
    });
    expect((await loadSetup(c)).clis[0]).toMatchObject({ status: "blocked" });
  });

  it("is blocked when the CLI is older than the minimum, and a bit newer is fine", async () => {
    const { c } = await make(() => []);
    c.compat = { codex: { minimum: "2.0.0", verified: "0.5.0" } } as never;
    expect((await loadSetup(c)).clis[0]).toMatchObject({ status: "blocked" });
    c.compat = { codex: { minimum: "0.1.0", verified: "0.5.0" } } as never;
    c.adapters = [
      fakeAdapter({
        cli: "codex",
        displayName: "Codex",
        detect: async () => ({ installed: true, version: "1.2.0", configPaths: [] }),
      }),
    ];
    expect((await loadSetup(c)).clis[0]).toMatchObject({
      status: "ready",
      note: "a bit newer than we tested, should be fine",
    });
  });
});

describe("healthFrom", () => {
  it("reports sync only when it is on", () => {
    const clis = [{ cli: "codex", label: "Codex", status: "ready" as const }];
    expect(healthFrom({ daemon: "running", sync: "online", clis }).map((h) => h.text)).toEqual([
      "Conveno is running",
      "1 of 1 CLIs ready",
      "Sync is online",
      "Up to date",
    ]);
    expect(healthFrom({ daemon: "running", clis }).some((h) => /Sync/.test(h.text))).toBe(false);
  });
});

describe("planFix and applyFix", () => {
  it("shows the change, then writes it with a backup", async () => {
    const { c, file } = await make((f) => [change(f, "mcp", "add")]);
    const plan = await planFix(c, "init:codex");
    expect(plan.files).toHaveLength(1);
    expect(plan.files[0]).toMatchObject({ isNew: true, summary: "Change mcp" });
    expect(plan.files[0]?.lines).toContain("+after");
    expect(plan.files[0]?.path.startsWith("~")).toBe(true);

    await applyFix(c, "init:codex");
    expect(await readFile(file, "utf8")).toBe("after\n");
  });

  it("changes nothing when there is nothing to do", async () => {
    const { c, file } = await make(() => []);
    await applyFix(c, "init:codex");
    await expect(readFile(file, "utf8")).rejects.toThrow();
  });

  it("plans a removal through the adapter's uninstall plan", async () => {
    const { c, file } = await make(() => [], {
      uninstallPlan: async () => [{ ...change(file0(c), "mcp", "remove", "before\n"), after: "" }],
    });
    await seed(file0(c), "before\n");
    expect((await planFix(c, "uninstall:codex")).files[0]?.lines).toContain("-before");
    await applyFix(c, "uninstall:codex");
    expect(await readFile(file0(c), "utf8")).toBe("");
    void file;
  });

  it("explains a plan that fails", async () => {
    const { c } = await make(() => {
      throw new Error("bad toml");
    });
    expect((await planFix(c, "init:codex")).error).toContain("bad toml");
    await expect(applyFix(c, "init:codex")).rejects.toThrow("bad toml");
  });

  it("refuses an id it does not know", async () => {
    const { c } = await make(() => []);
    expect((await planFix(c, "nope")).error).toBeTruthy();
    expect(parseFixId("init:codex")).toEqual({ kind: "init", cli: "codex" });
    expect(parseFixId("relay:on")).toEqual({ kind: "relay" });
    expect(parseFixId("x")).toBeUndefined();
  });
});

const file0 = (c: TestCtx) => join(c.home, "cfg.txt");

describe("extras and binding", () => {
  it("keeps the helpers answer in settings and reads it back", async () => {
    const { c } = await make(() => []);
    expect((await getExtras(c)).helpers).toBe(false);
    setHelpers(c, true);
    expect((await getExtras(c)).helpers).toBe(true);
    expect((await getExtras(c)).askBeforeRisky).toBe(false);
  });

  it("keeps the desktop alert choice, on by default", async () => {
    const { c } = await make(() => []);
    expect((await getExtras(c)).notifyDesktop).toBe(true);
    setNotify(c, false);
    expect((await getExtras(c)).notifyDesktop).toBe(false);
    setNotify(c, true);
    expect((await getExtras(c)).notifyDesktop).toBe(true);
    expect((await getExtras(c)).notifyForcedOff).toBe(false);
  });

  it("maps a row directly", async () => {
    const { c } = await make(() => []);
    const adapter = c.adapters[0];
    if (!adapter) throw new Error("no adapter");
    expect(
      checkFromRow(
        {
          adapter,
          detection: { installed: true, version: "1.0.0", configPaths: [] },
          mcp: "ok",
          hooks: "ok",
        },
        {},
      ).status,
    ).toBe("ready");
  });
});
