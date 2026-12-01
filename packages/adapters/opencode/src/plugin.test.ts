import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "./index.js";
import { pluginSource } from "./plugin.js";
import { pluginSourceV2 } from "./plugin-v2.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * A stand-in for `conveno`: Idle prints "CONTINUE" (when `idle`), Title prints the name, and Listen
 * prints "WAKE" (when `wake`), as if work arrived while the session was idle.
 */
async function fakeConveno(opts: {
  idle?: boolean;
  wake?: boolean;
  name?: string;
}): Promise<string> {
  const script = join(dir, "fake-conveno.mjs");
  const requeued = JSON.stringify(join(dir, "requeued.json"));
  await writeFile(
    script,
    `let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const i=JSON.parse(s);const e=i.hook_event_name;
if(e==="Idle"&&${opts.idle ? "true" : "false"})process.stdout.write("CONTINUE");
if(e==="Title"&&${JSON.stringify(opts.name ?? "")})process.stdout.write(${JSON.stringify(opts.name ?? "")});
if(e==="Listen"&&${opts.wake ? "true" : "false"})process.stdout.write("#conveno-ids m1,m2\\nWAKE");
if(e==="Requeue")process.getBuiltinModule("node:fs").writeFileSync(${requeued},JSON.stringify(i.ids));});\n`,
  );
  return script;
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
}

function v2Context() {
  const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = [];
  let failPrompt = false;
  const titles: Array<{ sessionID: string; title: string }> = [];
  let idleHook: ((e: { sessionID: string }) => Promise<void>) | undefined;
  let push: (e: unknown) => void = () => undefined;
  const ctx = {
    location: { directory: "/here" },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        ...(sessionID === "sub" ? { parentID: "ses_main" } : {}),
        location: { directory: "/here" },
      }),
      prompt: async (p: { sessionID: string; text: string; delivery?: string }) => {
        if (failPrompt) throw new Error("busy");
        prompts.push(p);
      },
      update: async (u: { sessionID: string; title: string }) => {
        titles.push(u);
      },
      hook: async (name: string, cb: (e: { sessionID: string }) => Promise<void>) => {
        if (name === "experimental.idle") idleHook = cb;
        return {};
      },
    },
    event: {
      subscribe: (o: { signal: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          const queue: unknown[] = [];
          let wake: (() => void) | undefined;
          push = (e) => {
            queue.push(e);
            wake?.();
          };
          while (!o.signal.aborted) {
            if (queue.length === 0) await new Promise<void>((r) => (wake = r));
            const next = queue.shift();
            if (next) yield next;
          }
        },
      }),
    },
  };
  return {
    ctx,
    prompts,
    titles,
    fail: () => (failPrompt = true),
    idle: () => idleHook,
    push: (e: unknown) => push(e),
  };
}

describe("OpenCode 2.x plugin: idle hook, queue delivery and title", () => {
  async function load(opts: Parameters<typeof fakeConveno>[0]) {
    const script = await fakeConveno(opts);
    const file = join(dir, "conveno.mjs");
    await writeFile(file, pluginSourceV2([process.execPath, script]));
    return (await import(`${file}?${Math.random()}`)).default;
  }

  it("registers experimental.idle and admits waiting messages with delivery queue", async () => {
    const plugin = await load({ idle: true });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    expect(t.idle()).toBeDefined();
    await t.idle()?.({ sessionID: "ses_main" });
    await t.idle()?.({ sessionID: "sub" });
    expect(t.prompts).toEqual([{ sessionID: "ses_main", text: "CONTINUE", delivery: "queue" }]);
    cleanup();
  });

  it("admits nothing from the idle hook when nothing is waiting", async () => {
    const plugin = await load({ idle: false });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    await t.idle()?.({ sessionID: "ses_main" });
    expect(t.prompts).toEqual([]);
    cleanup();
  });

  it("wakes an idle session with delivery queue", async () => {
    const plugin = await load({ wake: true });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    t.push({ type: "session.execution.succeeded", data: { sessionID: "ses_main" } });
    await until(() => t.prompts.length > 0);
    expect(t.prompts).toEqual([{ sessionID: "ses_main", text: "WAKE", delivery: "queue" }]);
    cleanup();
  });

  it("hands the messages back with Requeue when the prompt fails", async () => {
    const plugin = await load({ wake: true });
    const t = v2Context();
    t.fail();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    t.push({ type: "session.execution.succeeded", data: { sessionID: "ses_main" } });
    const file = join(dir, "requeued.json");
    await until(() => existsSync(file));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(["m1", "m2"]);
    expect(t.prompts).toEqual([]);
    cleanup();
  });

  it("sets the title to the Conveno name once, not on every turn end", async () => {
    const plugin = await load({ name: "alice" });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    const ended = { type: "session.execution.succeeded", data: { sessionID: "ses_main" } };
    t.push(ended);
    await until(() => t.titles.length > 0);
    t.push(ended);
    await new Promise((r) => setTimeout(r, 300));
    expect(t.titles).toEqual([{ sessionID: "ses_main", title: "alice" }]);
    cleanup();
  });

  it("steers a prompt that lands while a new execution is already running", async () => {
    const plugin = await load({ wake: true });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.idle() !== undefined);
    // The end handler is still starting Listen when the next execution begins.
    t.push({ type: "session.execution.succeeded", data: { sessionID: "ses_main" } });
    t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
    await until(() => t.prompts.length > 0);
    expect(t.prompts).toEqual([{ sessionID: "ses_main", text: "WAKE", delivery: "steer" }]);
    cleanup();
  });

  it("still works on a 2.x server without the session hook", async () => {
    const plugin = await load({ wake: true });
    const t = v2Context();
    (t.ctx.session as { hook?: unknown }).hook = undefined;
    const cleanup = plugin.setup(t.ctx);
    t.push({ type: "session.execution.succeeded", data: { sessionID: "ses_main" } });
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]?.delivery).toBe("queue");
    cleanup();
  });
});

describe("OpenCode 1.x plugin: title and idle wake", () => {
  it("sets the title and prompts a woken idle session", async () => {
    const script = await fakeConveno({ wake: true, name: "bob" });
    const file = join(dir, "conveno1.mjs");
    await writeFile(file, pluginSource([process.execPath, script]));
    const mod = await import(`${file}?${Math.random()}`);
    const updates: unknown[] = [];
    const prompts: unknown[] = [];
    const client = {
      session: {
        get: async () => ({ data: {} }),
        update: async (a: unknown) => void updates.push(a),
        promptAsync: async (a: unknown) => void prompts.push(a),
      },
    };
    const hooks = await mod.ConvenoPlugin({ client });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "s1" } } });
    await until(() => prompts.length > 0 && updates.length > 0);
    expect(updates).toEqual([{ path: { id: "s1" }, body: { title: "bob" } }]);
    expect(prompts).toEqual([
      { path: { id: "s1" }, body: { parts: [{ type: "text", text: "WAKE" }] } },
    ]);
    await hooks.dispose();
  });
});

describe("OpenCode 1.x plugin: failed prompt_async", () => {
  async function loadV1() {
    const script = await fakeConveno({ wake: true });
    const file = join(dir, "conveno1e.mjs");
    await writeFile(file, pluginSource([process.execPath, script]));
    const mod = await import(`${file}?${Math.random()}`);
    const prompts: unknown[] = [];
    const client = {
      session: {
        get: async () => ({ data: {} }),
        update: async () => undefined,
        promptAsync: async (a: unknown) => void prompts.push(a),
      },
    };
    return { hooks: await mod.ConvenoPlugin({ client }), prompts };
  }
  const idle = { type: "session.idle", properties: { sessionID: "s1" } };

  it("requeues the batch when session.error follows the 204", async () => {
    const { hooks, prompts } = await loadV1();
    await hooks.event({ event: idle });
    await until(() => prompts.length > 0);
    await hooks.event({ event: { type: "session.error", properties: { sessionID: "s1" } } });
    const file = join(dir, "requeued.json");
    await until(() => existsSync(file));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(["m1", "m2"]);
    await hooks.dispose();
  });

  it("still requeues when an idle event arrives before the error", async () => {
    // Listen hands over once; a second idle (a cancel with no runner publishes one) must not
    // drop the remembered batch.
    const script = join(dir, "once.mjs");
    const marker = join(dir, "listened");
    await writeFile(
      script,
      `const fs=process.getBuiltinModule("node:fs");let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const i=JSON.parse(s);const e=i.hook_event_name;
if(e==="Listen"&&!fs.existsSync(${JSON.stringify(marker)})){fs.writeFileSync(${JSON.stringify(marker)},"1");process.stdout.write("#conveno-ids m1,m2\\nWAKE");}
if(e==="Requeue")fs.writeFileSync(${JSON.stringify(join(dir, "requeued.json"))},JSON.stringify(i.ids));});\n`,
    );
    const file = join(dir, "conveno1o.mjs");
    await writeFile(file, pluginSource([process.execPath, script]));
    const mod = await import(`${file}?${Math.random()}`);
    const prompts: unknown[] = [];
    const client = {
      session: {
        get: async () => ({ data: {} }),
        update: async () => undefined,
        promptAsync: async (a: unknown) => void prompts.push(a),
      },
    };
    const hooks = await mod.ConvenoPlugin({ client });
    await hooks.event({ event: idle });
    await until(() => prompts.length > 0);
    await hooks.event({ event: idle });
    await new Promise((r) => setTimeout(r, 300));
    await hooks.event({ event: { type: "session.error", properties: { sessionID: "s1" } } });
    const out = join(dir, "requeued.json");
    await until(() => existsSync(out));
    expect(JSON.parse(await readFile(out, "utf8"))).toEqual(["m1", "m2"]);
    expect(prompts).toHaveLength(1);
    await hooks.dispose();
  });

  it("does not requeue once the session turned busy", async () => {
    const { hooks, prompts } = await loadV1();
    await hooks.event({ event: idle });
    await until(() => prompts.length > 0);
    await hooks.event({
      event: { type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } },
    });
    await hooks.event({ event: { type: "session.error", properties: { sessionID: "s1" } } });
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(join(dir, "requeued.json"))).toBe(false);
    await hooks.dispose();
  });
});

describe("OpenCode 1.x plugin: stale sent ids", () => {
  it("does not requeue on a session.error long after the prompt was sent", async () => {
    const script = await fakeConveno({ wake: true });
    const file = join(dir, "conveno1ttl.mjs");
    await writeFile(file, pluginSource([process.execPath, script]));
    const mod = await import(`${file}?${Math.random()}`);
    const prompts: unknown[] = [];
    const client = {
      session: {
        get: async () => ({ data: {} }),
        update: async () => undefined,
        promptAsync: async (a: unknown) => void prompts.push(a),
      },
    };
    const hooks = await mod.ConvenoPlugin({ client });
    await hooks.event({ event: { type: "session.idle", properties: { sessionID: "s1" } } });
    await until(() => prompts.length > 0);
    const real = Date.now;
    Date.now = () => real() + 120000;
    try {
      await hooks.event({ event: { type: "session.error", properties: { sessionID: "s1" } } });
    } finally {
      Date.now = real;
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(existsSync(join(dir, "requeued.json"))).toBe(false);
    await hooks.dispose();
  });
});

describe("hook Title event", () => {
  it("prints the Conveno name of the session and nothing without one", async () => {
    const named = {
      "session.byHost": async () => ({ session: { id: "x", name: "carol" } }),
    };
    const out = await opencodeAdapter.hook("Title", {}, { client: named as never, hostPid: 9 });
    expect(out).toEqual({ stdout: "carol", exitCode: 0 });
    const none = { "session.byHost": async () => ({ session: null }) };
    expect(await opencodeAdapter.hook("Title", {}, { client: none as never, hostPid: 9 })).toEqual({
      stdout: "",
      exitCode: 0,
    });
  });
});

describe("hook ids and Requeue", () => {
  const ulid = "01HZ00000000000000000000A1";
  const session = { id: "01HZ0000000000000000008888", name: "x" };

  it("Listen prefixes the ids of the messages it hands over", async () => {
    const msg = {
      kind: "text",
      body: { text: "hi" },
      id: ulid,
      from: ulid,
      to: "x",
      urgent: false,
      createdAt: "2026-11-27T14:02:11.000Z",
      fromName: "claude@web",
      fromCli: "claude",
    };
    const client = {
      "session.byHost": async () => ({ session }),
      "events.subscribe": async () => ({ subscribed: [] }),
      onEvent: () => () => undefined,
      "turn.wake": async () => ({
        messages: [msg],
        remaining: 0,
        orchestrator: null,
        superseded: false,
      }),
    };
    const out = await opencodeAdapter.hook("Listen", {}, { client: client as never, hostPid: 9 });
    expect(out.stdout.startsWith(`#conveno-ids ${ulid}\n`)).toBe(true);
    expect(out.stdout).toContain("hi");
  });

  it("Requeue gives the ids back to the daemon", async () => {
    const calls: unknown[] = [];
    const client = {
      "session.byHost": async () => ({ session }),
      "message.requeue": async (p: unknown) => {
        calls.push(p);
        return { requeued: 1 };
      },
    };
    await opencodeAdapter.hook("Requeue", { ids: [ulid] }, { client: client as never, hostPid: 9 });
    expect(calls).toEqual([{ sessionId: session.id, ids: [ulid] }]);
  });
});
