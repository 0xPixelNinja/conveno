import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "./apply.js";
import { activeTiers, inspect } from "./doctor.js";
import { main } from "./main.js";
import {
  OPTION_ID,
  OPTION_QUESTION,
  optionalAdapter,
  type TestCtx,
  testCtx,
} from "./test-utils.js";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

async function make(over: Parameters<typeof testCtx>[0] = {}, adapterOver = {}) {
  const c = await testCtx(over);
  ctxs.push(c);
  const dir = join(c.home, "cfg");
  await mkdir(dir, { recursive: true });
  c.adapters = [optionalAdapter(dir, adapterOver)];
  return { c, base: join(dir, "base.txt"), extra: join(dir, "extra.txt") };
}

describe("init: optional setups", () => {
  it("asks the question as yes/no with default no, and a no leaves the part out", async () => {
    const asked: [string, boolean][] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q, d) => {
        asked.push([q, d]);
        return q !== OPTION_QUESTION;
      },
    });
    expect(await main(["init"], c)).toBe(0);
    expect(asked[0]).toEqual([OPTION_QUESTION, false]);
    expect(existsSync(base)).toBe(true);
    expect(existsSync(extra)).toBe(false);
  });

  it("a yes passes the id to plan and writes the part", async () => {
    const { c, extra } = await make({
      interactive: true,
      confirm: async () => true,
    });
    expect(await main(["init"], c)).toBe(0);
    expect(existsSync(extra)).toBe(true);
  });

  it("--yes answers no without asking", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(asked).not.toContain(OPTION_QUESTION);
    expect(existsSync(base)).toBe(true);
    expect(existsSync(extra)).toBe(false);
  });

  it("--yes --accept <id> says yes without a terminal", async () => {
    const { c, extra } = await make();
    expect(await main(["init", "--yes", "--accept", OPTION_ID], c)).toBe(0);
    expect(existsSync(extra)).toBe(true);
  });

  it("rejects an unknown --accept id with exit 2 and writes nothing", async () => {
    const { c, base } = await make();
    expect(await main(["init", "--yes", "--accept", "nope"], c)).toBe(2);
    expect(c.errText()).toContain('Unknown option "nope"');
    expect(existsSync(base)).toBe(false);
  });

  it("does not ask for a part that is already on", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    await writeFile(extra, "on\n");
    await writeFile(base, "on\n");
    expect(await main(["init"], c)).toBe(0);
    expect(asked).toEqual([]);
    expect(c.outText()).toContain("already set up");
  });

  it("--dry-run shows what a yes would change, asks nothing and writes nothing", async () => {
    const asked: string[] = [];
    const { c, base, extra } = await make({
      interactive: true,
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(asked).toEqual([]);
    const out = c.outText();
    expect(out).toContain(OPTION_QUESTION);
    expect(out).toContain(`--accept ${OPTION_ID}`);
    expect(out).toContain("Extra part");
    expect(existsSync(base)).toBe(false);
    expect(existsSync(extra)).toBe(false);
  });

  it("--dry-run still shows the question when everything else is set up", async () => {
    const { c, base } = await make();
    await writeFile(base, "on\n");
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(c.outText()).toContain("Extra part");
  });

  it("shows --accept in init --help", async () => {
    const { c } = await make();
    expect(await main(["init", "--help"], c)).toBe(0);
    expect(c.outText()).toContain("--accept <ids>");
  });
});

describe("init: options that default to yes", () => {
  /** A Codex-like tool: one file edit option and one follow-up step that approves it in the tool. */
  async function codexLike(
    over: Parameters<typeof testCtx>[0] = {},
    apply: () => Promise<{ ok: true } | { ok: false; message: string }> = async () => ({
      ok: true,
    }),
  ) {
    let approved = false;
    const calls: string[] = [];
    const made = await make(over, {
      cli: "codex",
      displayName: "Fake Codex",
      optional: [
        {
          id: "trust",
          question: "Approve Conveno in Codex now?",
          defaultYes: true,
          approval: true,
          enabled: async () => approved,
          apply: async () => {
            calls.push("apply");
            const r = await apply();
            approved = r.ok;
            return r;
          },
        },
      ],
    });
    return { ...made, calls };
  }

  it("asks with yes as the default", async () => {
    const asked: [string, boolean][] = [];
    const { c, calls } = await codexLike({
      interactive: true,
      confirm: async (q, d) => {
        asked.push([q, d]);
        return true;
      },
    });
    expect(await main(["init"], c)).toBe(0);
    expect(asked[0]).toEqual(["Approve Conveno in Codex now?", true]);
    expect(calls).toEqual(["apply"]);
  });

  it("--yes says yes to it without --accept, after the files are written", async () => {
    const { c, base, calls } = await codexLike();
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(existsSync(base)).toBe(true);
    expect(calls).toEqual(["apply"]);
    expect(c.outText()).toContain("Approved Conveno in Fake Codex.");
    expect(c.outText()).not.toContain("Codex asks you to approve Conveno once");
  });

  it("--accept names the wanted ones only", async () => {
    const { c, calls } = await codexLike();
    await main(["init", "--yes", "--accept", "trust"], c);
    expect(calls).toEqual(["apply"]);
    const none = await codexLike();
    // An --accept that names another option leaves this one off.
    none.c.adapters = [
      optionalAdapter(join(none.c.home, "cfg"), {
        cli: "codex",
        optional: [
          ...(none.c.adapters[0]?.optional ?? []),
          { id: "other", question: "x", enabled: async () => false },
        ],
      }),
    ];
    await main(["init", "--yes", "--accept", "other"], none.c);
    expect(none.calls).toEqual([]);
    expect(none.c.outText()).toContain("Codex asks you to approve Conveno once");
  });

  it("a no changes nothing and keeps the finish note", async () => {
    const { c, calls } = await codexLike({
      interactive: true,
      confirm: async (q) => !q.includes("Approve"),
    });
    expect(await main(["init"], c)).toBe(0);
    expect(calls).toEqual([]);
    expect(c.outText()).toContain("Codex asks you to approve Conveno once");
  });

  it("a failed approval is one friendly line, the note stays, and setup still succeeds", async () => {
    const { c, base } = await codexLike({}, async () => ({
      ok: false,
      message: "Couldn't approve Conveno in Codex. It will ask you the first time.",
    }));
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(existsSync(base)).toBe(true);
    expect(c.outText()).toContain("Couldn't approve Conveno in Codex.");
    expect(c.outText()).toContain("Codex asks you to approve Conveno once");
  });

  it("an approval that throws does not fail setup", async () => {
    const { c } = await codexLike({}, async () => {
      throw new Error("boom");
    });
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(c.outText()).toContain("Codex asks you to approve Conveno once");
  });

  it("re-running when the files are in place still approves", async () => {
    const { c, base, calls } = await codexLike();
    await writeFile(base, "on\n");
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(calls).toEqual(["apply"]);
  });
});

describe("init: approvals the tool writes itself", () => {
  /** A tool whose approval is written into its own config file, outside the plan. */
  async function approving(over: Parameters<typeof testCtx>[0] = {}, approvedAtStart = false) {
    let approved = approvedAtStart;
    const calls: string[] = [];
    const made = await make(over);
    const tool = join(made.c.home, "cfg", "tool.toml");
    await writeFile(tool, "model = 1\n");
    made.c.adapters = [
      optionalAdapter(join(made.c.home, "cfg"), {
        cli: "codex",
        displayName: "Fake Codex",
        optional: [
          {
            id: "trust",
            question: "Approve Conveno in Codex now?",
            defaultYes: true,
            approval: true,
            enabled: async () => approved,
            applyWrites: () => ({
              paths: [tool],
              note: "Also approves Conveno's hooks in Fake Codex: it writes hooks.state in ~/cfg/tool.toml",
            }),
            apply: async () => {
              calls.push("apply");
              await writeFile(tool, "model = 1\n[hooks.state]\n");
              approved = true;
              return { ok: true };
            },
          },
        ],
      }),
    ];
    return { ...made, tool, calls };
  }

  it("says so in the dry run instead of 'Nothing else is touched'", async () => {
    const { c, tool, calls } = await approving();
    expect(await main(["init", "--dry-run"], c)).toBe(0);
    expect(c.outText()).toContain("Also approves Conveno's hooks in Fake Codex");
    expect(c.outText()).not.toContain("Nothing else is touched");
    expect(calls).toEqual([]);
    expect(await readFile(tool, "utf8")).toBe("model = 1\n");
  });

  it("says so with the plan, backs the file up first, and records it for uninstall", async () => {
    const { c, tool, calls } = await approving();
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(c.outText()).toContain("Also approves Conveno's hooks in Fake Codex");
    expect(calls).toEqual(["apply"]);
    const root = join(c.dataDir, "backups");
    const [stamp] = await readdir(root);
    const dir = join(root, stamp ?? "");
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    const entry = manifest.entries.find((e: { path: string }) => e.path === tool);
    expect(entry.backup).toBeTruthy();
    expect(await readFile(join(dir, entry.backup), "utf8")).toBe("model = 1\n");
    // The file as the tool left it, so uninstall can still restore the backup.
    expect(entry.afterSha256).toBe(sha256(await readFile(tool)));
  });

  it("approves again after the hooks change, when it was already on", async () => {
    const { c, calls } = await approving({}, true);
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(calls).toEqual(["apply"]);
    expect(c.outText()).toContain("Approved Conveno in Fake Codex.");
  });

  it("does not approve again when nothing changed", async () => {
    const { c, base, calls } = await approving({}, true);
    await writeFile(base, "on\n");
    expect(await main(["init", "--yes"], c)).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("doctor: optional setups", () => {
  it("reports idle wake only while the optional part is on", async () => {
    const { c, base, extra } = await make();
    await writeFile(base, "on\n");
    const off = await inspect(c, c.adapters[0] as never);
    expect(activeTiers(off)).not.toContain("idle wake");
    await writeFile(extra, "on\n");
    const on = await inspect(c, c.adapters[0] as never);
    expect(activeTiers(on)).toContain("idle wake");
  });

  it("prints doctorNotes for the CLI", async () => {
    const { c } = await make({}, { doctorNotes: async () => ["Asks once to approve it."] });
    expect(await main(["doctor"], c)).toBe(0);
    expect(c.errText()).toContain("Fake Copilot: Asks once to approve it.");
  });
});
