import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import codexAdapter from "@conveno/adapter-codex";
import opencodeAdapter from "@conveno/adapter-opencode";
import type { ConfigChange } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "./main.js";
import { fakeAdapter, type TestCtx, testCtx } from "./test-utils.js";
import { VERSION } from "./version.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const make = async (over: Parameters<typeof testCtx>[0] = {}) => {
  const c = await testCtx(over);
  ctxs.push(c);
  return c;
};

const change = (
  component: ConfigChange["component"],
  kind: ConfigChange["kind"],
): ConfigChange => ({
  component,
  kind,
  path: "/x",
  before: null,
  after: "",
  description: "Whatever wording an adapter chooses, with hook and MCP in it.",
});

/** An adapter with hooks whose plan is the given changes. */
const planned = (...changes: ConfigChange[]) =>
  fakeAdapter({
    cli: "codex",
    displayName: "Codex",
    deliveryTier: "next_turn",
    plan: async () => changes,
  });

describe("doctor: configured, not configured, needs an update", () => {
  it("is quiet about a CLI whose plan is empty", async () => {
    const c = await make({ adapters: [planned()] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("Codex is missing");
    expect(c.errText()).not.toContain("needs an update");
  });

  it("says a CLI that was never set up is missing the tools and the wake-up hooks", async () => {
    const c = await make({ adapters: [planned(change("mcp", "add"), change("hooks", "add"))] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("not configured");
    expect(c.outText()).not.toContain("needs update");
    expect(c.errText()).toContain("Codex is missing the");
    expect(c.errText()).toContain("conveno setup");
  });

  it("says an out of date MCP entry needs an update, not that it is missing", async () => {
    const c = await make({ adapters: [planned(change("mcp", "update"))] });
    expect(await main(["doctor"], c)).toBe(0);
    const out = c.outText();
    expect(out).toContain("needs update");
    expect(out).not.toContain("not configured");
    expect(out).toContain("needs an update");
    const err = c.errText();
    expect(err).toContain("Codex needs an update.");
    expect(err).toContain("the tools");
    expect(err).not.toContain("is missing");
    expect(err).toContain("fix  Run conveno setup");
    expect(out).toMatch(/^0 ok, 2 warnings, 0 problems$/m);
  });

  it("separates the parts: hooks missing and the MCP entry out of date", async () => {
    const c = await make({ adapters: [planned(change("mcp", "update"), change("hooks", "add"))] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain("Codex is missing the");
  });

  it("does not call a part out of date when only the other one is", async () => {
    const c = await make({ adapters: [planned(change("hooks", "update"))] });
    await main(["doctor"], c);
    const row =
      c
        .outText()
        .split("\n")
        .find((l) => l.includes("codex")) ?? "";
    expect(row).toMatch(/yes\s+needs update/);
  });

  it("does not read the description to decide", async () => {
    const c = await make({
      adapters: [
        fakeAdapter({
          cli: "codex",
          displayName: "Codex",
          deliveryTier: "next_turn",
          plan: async () => [{ ...change("mcp", "update"), description: "Add hooks and Add MCP" }],
        }),
      ],
    });
    await main(["doctor"], c);
    expect(c.errText()).toContain("Codex needs an update.");
    expect(c.errText()).not.toContain("the wake-up hooks");
  });

  it("treats an adapter without hooks (inbox) by its MCP part alone", async () => {
    const c = await make({
      adapters: [fakeAdapter({ plan: async () => [change("mcp", "update")] })],
    });
    await main(["doctor"], c);
    expect(c.errText()).toContain("Fake CLI needs an update.");
    expect(c.outText()).toMatch(/needs update\s+n\/a/);
  });
});

describe("doctor --cli", () => {
  const broken = () =>
    fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      plan: async () => {
        throw new Error("config is not valid TOML");
      },
    });
  const fine = () => fakeAdapter({ cli: "opencode", displayName: "OpenCode" });

  it("judges only the CLIs it is given", async () => {
    const c = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor"], c)).toBe(1);
    const only = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor", "--cli", "opencode"], only)).toBe(0);
    expect(only.outText()).not.toContain("Codex");
    expect(only.errText()).not.toContain("Codex");
  });

  it("still fails for a listed CLI that has a problem", async () => {
    const c = await make({ adapters: [broken(), fine()] });
    expect(await main(["doctor", "--cli", "codex,opencode"], c)).toBe(1);
  });

  it("refuses a CLI name it does not know", async () => {
    const c = await make({ adapters: [fine()] });
    expect(await main(["doctor", "--cli", "nope"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown CLI "nope"');
  });
});

describe("doctor after an upgrade that adds default_tools_approval_mode (Codex)", () => {
  it("reports needs an update, and the plan changes only the missing line", async () => {
    const c = await make({ adapters: [codexAdapter] });
    const codexVersion = async () => ({ code: 0, stdout: "codex-cli 0.99.1\n" });
    const ctx = { ...c, exec: codexVersion };
    // A 0.1.0 install: the full entry and both hooks, without the approval mode.
    expect(await main(["init", "--yes"], ctx)).toBe(0);
    const config = join(c.home, ".codex", "config.toml");
    const text = await readFile(config, "utf8");
    await writeFile(config, text.replace(/^default_tools_approval_mode.*\n/m, ""));
    c.stdout.length = 0;
    c.stderr.length = 0;

    expect(await main(["doctor"], ctx)).toBe(0);
    expect(c.outText()).toMatch(/codex\s+Codex\s+\S+\s+needs update\s+yes/);
    expect(c.errText()).toContain("Codex needs an update.");
    expect(c.errText()).not.toContain("is missing");
    expect(c.errText()).toContain("conveno setup");

    // What init would write: the one new line and nothing else.
    c.stdout.length = 0;
    expect(await main(["init", "--dry-run"], ctx)).toBe(0);
    const added = c
      .outText()
      .split("\n")
      .filter((l) => /^\s*\+(?!\+\+)/.test(l));
    expect(added.map((l) => l.trim())).toEqual(['+default_tools_approval_mode = "approve"']);

    // init repairs it, and doctor is green.
    expect(await main(["init", "--yes"], ctx)).toBe(0);
    c.stdout.length = 0;
    c.stderr.length = 0;
    await main(["doctor"], ctx);
    expect(c.errText()).not.toContain("Codex needs an update");
    expect(c.errText()).not.toContain("Codex is missing");
    expect(c.outText()).toContain("1 ok");
  });
});

describe("doctor: CLI versions against compat.json", () => {
  /** A fully configured Codex that reports the given version. */
  const codexAt = (version: string | undefined) =>
    fakeAdapter({
      cli: "codex",
      displayName: "Codex",
      deliveryTier: "next_turn",
      detect: async () => ({ installed: true, version, binary: "codex", configPaths: [] }),
    });
  const minimum = "0.149.0";
  const compat = {
    codex: { minimum, broken: [{ from: "0.160.0", through: "0.160.2", why: "Messages are lost" }] },
  };

  it("is quiet about a version that is fine, including a newer one", async () => {
    for (const v of [minimum, "0.155.0", "0.173.0", "1.0.0"]) {
      const c = await make({ compat, adapters: [codexAt(v)] });
      expect(await main(["doctor"], c)).toBe(0);
      expect(c.errText()).not.toContain("too old");
      expect(c.errText()).not.toContain("known problem");
      // The daemon is not running in the test, so that is the one warning.
      expect(c.outText()).toMatch(/1 ok, 1 warning, 0 problems/);
    }
  });

  it("says once, without failing, that a version is too old", async () => {
    const older = "0.140.0";
    const c = await make({ compat, adapters: [codexAt(older)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain(`Codex ${older} is too old for Conveno.`);
    expect(c.errText()).toContain(`Update it to ${minimum} or newer`);
    expect(c.outText()).toMatch(/0 ok, 2 warnings, 0 problems/);
  });

  it("says that a known-broken version has a known problem, with the reason", async () => {
    const c = await make({ compat, adapters: [codexAt("0.160.1")] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain(
      "Codex 0.160.1 has a known problem with Conveno: Messages are lost.",
    );
    expect(c.errText()).toContain("Update it");
    expect(c.outText()).toMatch(/0 ok, 2 warnings, 0 problems/);
    const after = await make({ compat, adapters: [codexAt("0.160.3")] });
    await main(["doctor"], after);
    expect(after.errText()).not.toContain("known problem");
  });

  it("says nothing when the tool has no rules", async () => {
    const c = await make({ compat: { codex: {} }, adapters: [codexAt("0.1.0")] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("too old");
    expect(c.outText()).toMatch(/1 ok, 1 warning, 0 problems/);
  });

  it("says nothing when the CLI reports no version", async () => {
    const c = await make({ compat, adapters: [codexAt(undefined)] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).not.toContain("too old");
  });

  it("reads the rules from the fetch when the test gives none", async () => {
    const body = { schema: 2, tools: { codex: { minimum: "0.170.0" } }, acpAdapters: {} };
    const c = await make({ adapters: [codexAt("0.160.0")] });
    delete c.compat;
    c.compatFetch = (async () => ({ ok: true, json: async () => body })) as unknown as typeof fetch;
    await main(["doctor"], c);
    expect(c.errText()).toContain("Codex 0.160.0 is too old for Conveno.");
    expect(c.errText()).toContain("Update it to 0.170.0 or newer");
  });
});

describe("doctor: daemon version", () => {
  const fakeConnect = (version: string) =>
    (async () => ({
      daemonVersion: version,
      close: async () => undefined,
      "session.list": async () => ({ sessions: [] }),
    })) as never;

  it("warns when the running daemon is from another version, with the fix", async () => {
    const c = await make({ adapters: [planned()], connect: fakeConnect("0.0.1") });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("running 0.0.1");
    expect(c.errText()).toContain("background service is from");
    expect(c.errText()).toContain("conveno daemon stop");
  });
});

describe("doctor: sessions whose wake route went stale", () => {
  it("names each session that cannot be woken and why", async () => {
    const connect = (async () => ({
      daemonVersion: VERSION,
      close: async () => undefined,
      "session.list": async () => ({
        sessions: [
          { name: "antigravity@hopnyx-1", wakeable: false, wakeIssue: "port 43655 refused" },
          { name: "claude@hopnyx-1", wakeable: true },
        ],
      }),
    })) as never;
    const c = await make({ adapters: [planned()], connect });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain("1 session cannot be woken right now.");
    expect(c.errText()).toContain("antigravity@hopnyx-1: port 43655 refused");
    expect(c.errText()).not.toContain("claude@hopnyx-1");
  });
});

describe("doctor: adapter wake note and warnings", () => {
  const idle = (over: Parameters<typeof fakeAdapter>[0] = {}) =>
    fakeAdapter({
      cli: "claude",
      displayName: "Claude Code",
      deliveryTier: "next_turn",
      delivery: () => ({ nextTurn: true, endOfTurn: true, idleWake: true }),
      ...over,
    });

  it("keeps the standard wording when the adapter has no wake note", async () => {
    const c = await make({ adapters: [idle()] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("wakes idle sessions");
  });

  it("replaces the table note with the adapter's wake note", async () => {
    const seen: string[] = [];
    const c = await make({
      adapters: [
        idle({
          wakeNote: async (_env, detection) => {
            seen.push(detection.version ?? "");
            return "wakes idle sessions through its own inbox";
          },
        }),
      ],
    });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toContain("wakes idle sessions through");
    expect(c.outText()).not.toMatch(/wakes idle sessions(?! through)/);
    expect(seen).toEqual(["1.0.0"]);
  });

  it("falls back to the standard note when wakeNote says nothing or throws", async () => {
    for (const wakeNote of [
      async () => undefined,
      async () => {
        throw new Error("boom");
      },
    ]) {
      const c = await make({ adapters: [idle({ wakeNote })] });
      expect(await main(["doctor"], c)).toBe(0);
      expect(c.outText()).toContain("wakes idle sessions");
    }
  });

  it("does not use the wake note for a CLI without idle wake", async () => {
    const c = await make({
      adapters: [
        idle({
          delivery: () => ({ nextTurn: true, endOfTurn: true, idleWake: false }),
          wakeNote: async () => "wakes idle sessions through its own inbox",
        }),
      ],
    });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).not.toContain("through its own inbox");
  });

  it("prints each adapter warning with its fix and why, and counts them (the stopped daemon is the other warning)", async () => {
    const c = await make({
      adapters: [
        idle({
          doctorWarnings: async () => [
            {
              what: "The inbox folder is world-writable.",
              fix: "Run chmod 700 on it.",
              why: "Others could swap the socket.",
            },
            { what: "A second thing is off.", fix: "Turn it on." },
          ],
        }),
      ],
    });
    expect(await main(["doctor"], c)).toBe(0);
    const err = c.errText();
    expect(err).toContain("The inbox folder is world-writable.");
    expect(err).toContain("Run chmod 700 on it.");
    expect(err).toContain("Others could swap the socket.");
    expect(err).toContain("A second thing is off.");
    expect(c.outText()).toMatch(/^1 ok, 3 warnings, 0 problems$/m);
  });

  it("ignores a doctorWarnings that throws", async () => {
    const c = await make({
      adapters: [
        idle({
          doctorWarnings: async () => {
            throw new Error("boom");
          },
        }),
      ],
    });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.outText()).toMatch(/^1 ok, 1 warning, 0 problems$/m);
  });
});

describe("setup and doctor: version warnings share one wording", () => {
  const at = (cli: "codex" | "grok", displayName: string, version: string) =>
    fakeAdapter({
      cli,
      displayName,
      deliveryTier: "next_turn",
      detect: async () => ({ installed: true, version, binary: cli, configPaths: [] }),
      plan: async () => [change("mcp", "add"), change("hooks", "add")],
    });
  const compat = {
    codex: { minimum: "0.149.0" },
    grok: {
      minimum: "1.0.100",
      broken: [{ from: "2.0.0", through: "2.0.4", why: "Grok Build 2 needs 2.0.5 or newer" }],
    },
  };

  it("setup warns that a too-old tool is too old, and still plans its changes", async () => {
    const c = await make({ compat, adapters: [at("codex", "Codex", "0.148.0")] });
    expect(await main(["setup", "--dry-run", "--cli", "codex"], c)).toBe(0);
    expect(c.errText()).toContain("Codex 0.148.0 is too old for Conveno.");
    expect(c.errText()).toContain(
      "Update it to 0.149.0 or newer with npm install -g @openai/codex, then run conveno setup again.",
    );
    expect(c.outText()).toContain("Conveno would change 1 file");
  });

  it("setup warns about a known problem, with the version marked beta for Grok Build 2", async () => {
    const c = await make({ compat, adapters: [at("grok", "Grok Build", "2.0.3")] });
    expect(await main(["setup", "--dry-run", "--cli", "grok"], c)).toBe(0);
    expect(c.errText()).toContain(
      "Grok Build 2.0.3 (beta) has a known problem with Conveno: Grok Build 2 needs 2.0.5 or newer.",
    );
    expect(c.errText()).not.toContain("beta on 2.0");
  });

  it("doctor marks a Grok Build 2 version beta in its table, and not a Grok Build 1 version", async () => {
    const two = await make({ compat, adapters: [at("grok", "Grok Build", "2.0.13")] });
    expect(await main(["doctor", "--cli", "grok"], two)).toBe(0);
    expect(two.outText()).toContain("2.0.13 (beta)");
    const one = await make({ compat, adapters: [at("grok", "Grok Build", "1.0.120")] });
    expect(await main(["doctor", "--cli", "grok"], one)).toBe(0);
    expect(one.outText()).not.toContain("beta");
  });

  it("setup says a Grok Build 1 version too old is too old, without a beta mark", async () => {
    const c = await make({ compat, adapters: [at("grok", "Grok Build", "1.0.50")] });
    expect(await main(["setup", "--dry-run", "--cli", "grok"], c)).toBe(0);
    expect(c.errText()).toContain("Grok Build 1.0.50 is too old for Conveno.");
    expect(c.errText()).not.toContain("beta");
  });

  it("setup is quiet about a good version", async () => {
    const c = await make({ compat, adapters: [at("codex", "Codex", "0.150.0")] });
    expect(await main(["setup", "--dry-run", "--cli", "codex"], c)).toBe(0);
    expect(c.errText()).not.toContain("too old");
  });

  it("doctor does not call an unsupported version ready as a helper", async () => {
    const c = await make({ compat, adapters: [at("codex", "Codex", "0.148.0")] });
    await main(["doctor", "--cli", "codex"], c);
    expect(c.outText()).not.toMatch(/codex\s+ready/);
  });
});

describe("doctor: OpenCode before it can answer questions", () => {
  const run = async (version: string) => {
    const c = await make({
      adapters: [opencodeAdapter],
      compat: { opencode: { minimum: "2.2.1" } },
      exec: async (cmd: string) =>
        cmd === "opencode" ? { code: 0, stdout: `${version}\n` } : { code: 1, stdout: "" },
    });
    await main(["doctor", "--cli", "opencode"], c);
    return c.outText() + c.errText();
  };

  it("2.4.3 meets the minimum and gets the note", async () => {
    const text = await run("2.4.3");
    expect(text).toContain("OpenCode 2.4.3 cannot answer questions from Conveno");
    expect(text).not.toContain("too old");
  });

  it("2.4.5 gets no note", async () => {
    expect(await run("2.4.5")).not.toContain("cannot answer questions");
  });
});

describe("doctor: OpenCode below the minimum", () => {
  for (const version of ["2.2.0", "1.14.3"]) {
    it(`${version}: says it is too old once, with no config error`, async () => {
      const c = await make({
        adapters: [opencodeAdapter],
        compat: { opencode: { minimum: "2.2.1" } },
        exec: async (cmd: string) =>
          cmd === "opencode" ? { code: 0, stdout: `${version}\n` } : { code: 1, stdout: "" },
      });
      expect(await main(["doctor", "--cli", "opencode"], c)).toBe(0);
      expect(c.errText()).toContain(`OpenCode ${version} is too old for Conveno.`);
      expect(c.errText()).not.toContain("could not be read");
      expect(c.errText()).not.toContain("e_config");
      expect(c.outText()).not.toMatch(/opencode\s+ready/);
      expect(c.errText().match(/too old/g)?.length).toBe(1);
    });
  }

  it("setup warns and does not stop with a plan error", async () => {
    const c = await make({
      adapters: [opencodeAdapter],
      compat: { opencode: { minimum: "2.2.1" } },
      exec: async (cmd: string) =>
        cmd === "opencode" ? { code: 0, stdout: "2.2.0\n" } : { code: 1, stdout: "" },
    });
    expect(await main(["setup", "--dry-run", "--cli", "opencode"], c)).toBe(0);
    expect(c.errText()).toContain("OpenCode 2.2.0 is too old for Conveno.");
    expect(c.errText()).not.toContain("e_plan");
  });
});
