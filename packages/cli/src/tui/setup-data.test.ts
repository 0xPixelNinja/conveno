import { existsSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ConfigChange, dataPaths, readSettings, writeSettings } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  fakeAdapter,
  OPTION_ID,
  OPTION_QUESTION,
  optionalAdapter,
  seed,
  type TestCtx,
  testCtx,
} from "../test-utils.js";
import { problemsOf } from "./home/util.js";
import {
  applyFix,
  checkFromRow,
  deliveryWords,
  fixIdWith,
  getExtras,
  healthFrom,
  loadCheckup,
  loadSetup,
  parseFixId,
  planFix,
  setHelpers,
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
    expect(s.clis).toEqual([
      {
        cli: "codex",
        label: "Codex",
        version: "1.0.0",
        status: "ready",
        chosen: true,
        connected: true,
        // Nothing for Codex's ACP add-on is on this computer, and downloads are not allowed.
        helperBlock: "adapter-missing",
      },
    ]);
    expect(s.health.map((h) => h.text)).toEqual([
      "Conveno is not running yet. It starts with your first session.",
      "1 of 1 CLIs ready",
      "Up to date",
    ]);
  });

  it("is not set up when every part is missing", async () => {
    const { c } = await make((f) => [change(f, "mcp", "add"), change(f, "hooks", "add")]);
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-set-up" });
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
    const { c } = await make((f) => [change(f, "mcp", "add")], {
      detect: async () => ({ installed: false, configPaths: [] }),
    });
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-installed" });
    expect(s.health.map((h) => h.text)).toContain("No supported AI tool found on this computer");
  });

  it("still shows a connected tool whose program is gone, and counts it ready", async () => {
    const { c } = await make(() => [], {
      detect: async () => ({ installed: false, configPaths: [] }),
    });
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-installed", connected: true });
    expect(s.health.map((h) => h.text)).toContain("1 of 1 CLIs ready");
  });

  it("an unchosen tool that is not set up is no problem and is not counted", async () => {
    const { c } = await make((f) => [change(f, "mcp", "add"), change(f, "hooks", "add")]);
    writeSettings(dataPaths(c.platform, c.dataDir).settings, { tools: ["claude"] });
    const s = await loadSetup(c);
    expect(s.clis[0]).toMatchObject({ status: "not-set-up", chosen: false });
    expect(s.health.some((h) => h.fixId)).toBe(false);
    expect(s.health.map((h) => h.text)).toContain("No AI tools chosen yet");
    expect(problemsOf({ clis: s.clis, health: s.health })).toEqual([]);
  });

  it("takes the choice from the connected tools when none is saved, and saves it once", async () => {
    const { c } = await make(() => []);
    const file = dataPaths(c.platform, c.dataDir).settings;
    writeFileSync(file, "{}");
    expect((await loadSetup(c)).clis[0]).toMatchObject({ chosen: true });
    expect(readSettings(file).tools).toEqual(["codex"]);
  });

  it("is blocked when the config cannot be read", async () => {
    const { c } = await make(() => {
      throw new Error("bad toml");
    });
    expect((await loadSetup(c)).clis[0]).toMatchObject({ status: "blocked" });
  });

  it("warns, never blocks, when the CLI is older than the minimum (as doctor does)", async () => {
    const { c } = await make(() => []);
    c.compat = { codex: { minimum: "2.0.0", verified: "0.5.0" } } as never;
    const old = await loadSetup(c);
    expect(old.clis[0]).toMatchObject({ olderThan: "2.0.0" });
    expect(old.clis[0]?.status).not.toBe("blocked");
    expect(old.health.some((h) => h.level === "warn" && h.text.includes("older than 2.0.0"))).toBe(
      true,
    );
    expect(old.health.some((h) => h.level === "error")).toBe(false);
  });

  it("a bit newer than tested is fine", async () => {
    const { c } = await make(() => []);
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
  it("counts and fixes only the chosen tools", () => {
    const clis = [
      { cli: "claude", label: "Claude Code", status: "ready" as const, chosen: true },
      { cli: "codex", label: "Codex", status: "not-set-up" as const, chosen: false },
    ];
    const h = healthFrom({ daemon: "running", clis });
    expect(h.map((x) => x.text)).toEqual(["Conveno is running", "1 of 1 CLIs ready", "Up to date"]);
  });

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
    expect(parseFixId("init:codex")).toEqual({ kind: "init", cli: "codex", accept: [] });
    expect(parseFixId("relay:on")).toBeUndefined();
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

describe("optional setups in the Setup screen data", () => {
  async function withOption() {
    const c = await testCtx();
    ctxs.push(c);
    const dir = join(c.home, "cfg");
    c.adapters = [optionalAdapter(dir)];
    return { c, base: join(dir, "base.txt"), extra: join(dir, "extra.txt") };
  }

  it("planFix lists the question, off by default, and plans nothing extra", async () => {
    const { c } = await withOption();
    const plan = await planFix(c, "init:grok");
    expect(plan.options).toEqual([{ cli: "grok", id: OPTION_ID, question: OPTION_QUESTION }]);
    expect(plan.files.map((f) => f.summary)).toEqual(["Base part"]);
  });

  it("planFix with the id ticked shows the extra file", async () => {
    const { c } = await withOption();
    const plan = await planFix(c, `init:grok:${OPTION_ID}`);
    expect(plan.files.map((f) => f.summary)).toEqual(["Base part", "Extra part"]);
  });

  it("applyFix writes the extra part only when the id is in the fix id", async () => {
    const { c, base, extra } = await withOption();
    await applyFix(c, "init:grok");
    expect(existsSync(base)).toBe(true);
    expect(existsSync(extra)).toBe(false);
    await applyFix(c, `init:grok:${OPTION_ID}`);
    expect(existsSync(extra)).toBe(true);
  });

  it("does not offer a part that is already on", async () => {
    const { c, extra } = await withOption();
    await seed(extra, "on\n");
    expect((await planFix(c, "init:grok")).options).toBeUndefined();
  });

  it("parses and builds fix ids with accepted options", () => {
    expect(parseFixId("init:grok:a,b")).toEqual({
      kind: "init",
      cli: "grok",
      accept: ["a", "b"],
    });
    expect(fixIdWith("grok", ["a", "b"])).toBe("init:grok:a,b");
    expect(fixIdWith("grok", [])).toBe("init:grok");
  });
});

describe("loadCheckup", () => {
  const titles = (c: Awaited<ReturnType<typeof loadCheckup>>) => c.groups.map((g) => g.title);

  it("groups Conveno, each tool and the helpers", async () => {
    const { c } = await make(() => []);
    const check = await loadCheckup(c);
    expect(titles(check)).toEqual(["Conveno", "Codex", "Helpers"]);
    const codex = check.groups.find((g) => g.title === "Codex");
    expect(codex?.lines[0]).toEqual({ level: "ok", text: "Set up and working" });
    expect(codex?.lines.every((l) => !l.fixId)).toBe(true);
  });

  it("grades an old version as a warning under a tool that is set up, as doctor does", async () => {
    const { c } = await make(() => []);
    c.compat = { codex: { minimum: "2.0.0", verified: "0.5.0" } } as never;
    const codex = (await loadCheckup(c)).groups.find((g) => g.title === "Codex");
    expect(codex?.lines[0]).toEqual({ level: "ok", text: "Set up and working" });
    expect(codex?.lines).toContainEqual({
      level: "warn",
      text: "Codex is older than 2.0.0. Some features need that version, so update it when you can.",
    });
    expect(codex?.lines.some((l) => l.level === "error")).toBe(false);
  });

  it("puts a fix on what needs one", async () => {
    const { c } = await make((f) => [change(f, "mcp", "add"), change(f, "hooks", "add")]);
    const codex = (await loadCheckup(c)).groups.find((g) => g.title === "Codex");
    expect(codex?.lines).toContainEqual({
      level: "warn",
      text: "Not set up yet",
      fixId: "init:codex",
    });
  });

  it("explains a plan that cannot be read, with no fix", async () => {
    const { c } = await make(() => {
      throw new Error("bad file");
    });
    const codex = (await loadCheckup(c)).groups.find((g) => g.title === "Codex");
    expect(codex?.lines[0]?.level).toBe("error");
    expect(codex?.lines.some((l) => l.fixId)).toBe(false);
  });

  it("says in plain words how messages arrive", () => {
    expect(deliveryWords(["idle wake", "next turn"])).toBe("It wakes up when a message comes in.");
    expect(deliveryWords(["next turn"])).toBe("Messages arrive at your next prompt.");
    expect(deliveryWords(["inbox"])).toBe("It reads messages when it is asked to.");
  });
});
