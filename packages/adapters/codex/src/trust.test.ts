import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AdapterEnv } from "@conveno/core";
import { describe, expect, it } from "vitest";
import codexDefault, { createCodexAdapter, TRUST_OPTION } from "./index.js";
import { type HookMeta, type SpawnFn, trustConvenoHooks, untrustHooks } from "./trust.js";

const ours = (key: string, status: string, event = "Stop"): HookMeta => ({
  key,
  command: `conveno hook codex ${event}`,
  currentHash: `sha256:${key}`,
  trustStatus: status,
});

/** A fake `codex app-server`: answers JSON-RPC lines and records the calls. */
function fakeServer(hooks: HookMeta[], opts: { failWrite?: boolean; noProgram?: boolean } = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const spawned: { file: string; args: string[] }[] = [];
  const spawnFn = ((file: string, args: string[]) => {
    spawned.push({ file, args });
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    child.stdin = stdin;
    child.stdout = stdout;
    child.stderr = new PassThrough();
    child.kill = () => true;
    if (opts.noProgram) {
      setTimeout(() => child.emit("error", new Error("spawn codex ENOENT")), 0);
      return child;
    }
    let buf = "";
    stdin.on("data", (d) => {
      buf += String(d);
      for (;;) {
        const nl = buf.indexOf("\n");
        if (nl < 0) break;
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (typeof msg.id !== "number") continue;
        calls.push({ method: msg.method, params: msg.params });
        let result: unknown = {};
        if (msg.method === "hooks/list") result = { data: [{ hooks }] };
        if (msg.method === "config/batchWrite") {
          if (opts.failWrite) {
            stdout.write(`${JSON.stringify({ id: msg.id, error: { message: "denied" } })}\n`);
            continue;
          }
          for (const h of hooks) {
            const v = (msg.params.edits[0].value as Record<string, unknown>)[h.key];
            if (v) h.trustStatus = "trusted";
          }
        }
        stdout.write(`${JSON.stringify({ id: msg.id, result })}\n`);
      }
    });
    return child;
  }) as unknown as SpawnFn;
  return { spawnFn, calls, spawned };
}

describe("trustConvenoHooks", () => {
  it("trusts only Conveno's own, unmanaged hooks that need it", async () => {
    const hooks: HookMeta[] = [
      ours("a", "untrusted", "SessionStart"),
      ours("b", "modified"),
      ours("c", "trusted", "UserPromptSubmit"),
      { key: "x", command: "other-tool hook", currentHash: "h", trustStatus: "untrusted" },
      { ...ours("m", "untrusted"), isManaged: true },
      { key: "y", command: "echo hook codex-ish", currentHash: "h", trustStatus: "untrusted" },
    ];
    const s = fakeServer(hooks);
    const keys = await trustConvenoHooks("codex", ["app-server"], "/w", undefined, {
      spawnFn: s.spawnFn,
    });
    expect(keys).toEqual(["a", "b"]);
    const write = s.calls.find((c) => c.method === "config/batchWrite");
    expect(write?.params).toMatchObject({
      edits: [
        {
          keyPath: "hooks.state",
          value: { a: { trusted_hash: "sha256:a" }, b: { trusted_hash: "sha256:b" } },
          mergeStrategy: "upsert",
        },
      ],
    });
  });

  it("writes nothing when all are trusted", async () => {
    const s = fakeServer([ours("a", "trusted")]);
    expect(
      await trustConvenoHooks("codex", ["app-server"], "/w", undefined, { spawnFn: s.spawnFn }),
    ).toEqual([]);
    expect(s.calls.map((c) => c.method)).not.toContain("config/batchWrite");
  });
});

describe("untrustHooks", () => {
  it("removes only the named hook tables", () => {
    const toml = `model = "x"\n\n[hooks.state."a:b:0"]\ntrusted_hash = "sha256:1"\n\n[hooks.state."c:d:1"]\ntrusted_hash = "sha256:2"\n\n[other]\nk = 1\n`;
    const out = untrustHooks(toml, ["a:b:0"]);
    expect(out).not.toContain("a:b:0");
    expect(out).toContain('[hooks.state."c:d:1"]');
    expect(out).toContain("[other]");
    expect(untrustHooks(out, ["c:d:1"])).toBe(`model = "x"\n[other]\nk = 1\n`);
  });
});

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home: "/h",
  platform: "linux",
  cwd: "/w",
  exec: async () => ({ code: 0, stdout: "codex-cli 0.99.1\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

describe("codex trust option", () => {
  it("defaults to yes, is a first-run approval, and is on by default adapter", () => {
    const o = codexDefault.optional?.find((x) => x.id === TRUST_OPTION);
    expect(o).toMatchObject({ defaultYes: true, approval: true });
  });

  it("is enabled only once every Conveno hook is trusted", async () => {
    const hooks = [ours("a", "trusted"), ours("b", "untrusted")];
    const s = fakeServer(hooks);
    const o = createCodexAdapter({ spawnFn: s.spawnFn }).optional[0];
    expect(await o?.enabled(env())).toBe(false);
    const r = await o?.apply?.(env());
    expect(r).toEqual({ ok: true });
    expect(await o?.enabled(env())).toBe(true);
  });

  it("is not enabled when there are no hooks yet or codex cannot run", async () => {
    const none = createCodexAdapter({ spawnFn: fakeServer([]).spawnFn }).optional[0];
    expect(await none?.enabled(env())).toBe(false);
    const gone = createCodexAdapter({ spawnFn: fakeServer([], { noProgram: true }).spawnFn })
      .optional[0];
    expect(await gone?.enabled(env())).toBe(false);
  });

  it("reports a friendly line, and does not throw, when codex fails", async () => {
    const gone = createCodexAdapter({ spawnFn: fakeServer([], { noProgram: true }).spawnFn })
      .optional[0];
    const r = await gone?.apply?.(env());
    expect(r).toMatchObject({ ok: false });
    expect((r as { message: string }).message).toMatch(/first time you open/);
    const denied = createCodexAdapter({
      spawnFn: fakeServer([ours("a", "untrusted")], { failWrite: true }).spawnFn,
    }).optional[0];
    expect(await denied?.apply?.(env())).toMatchObject({ ok: false });
  });
});
