import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "./index.js";
import { pluginSource } from "./plugin.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-oc-plugin-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface FakeOptions {
  /** What each hook event prints. An event not listed prints nothing. */
  out?: Record<string, string>;
  /** Events whose process keeps running until it is killed, like the real Listen. */
  hang?: string[];
}

interface HookRun {
  hook_event_name: string;
  sessionID: string;
  directory: string;
  ids?: string[];
  hostPid?: number;
}

const EVENTS_FILE = () => join(dir, "events.jsonl");
const STOPPED_FILE = () => join(dir, "stopped");
const HUNG_PIDS_FILE = () => join(dir, "hung-pids");

/**
 * Every hanging hook was stopped. On Windows `child.kill()` ends the process without running its
 * SIGTERM handler, so the "stopped" file is not written there: a hook whose process is gone counts.
 */
function hungStopped(): boolean {
  if (existsSync(STOPPED_FILE())) return true;
  if (!existsSync(HUNG_PIDS_FILE())) return false;
  const pids = readFileSync(HUNG_PIDS_FILE(), "utf8").split("\n").filter(Boolean).map(Number);
  return (
    pids.length > 0 &&
    pids.every((pid) => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    })
  );
}

/**
 * A stand-in for `conveno`. It appends the stdin JSON of every hook run to events.jsonl, prints
 * what `out` says for the event, and for a `hang` event stays alive until it is killed (it then
 * appends to the "stopped" file).
 */
async function fakeConveno(opts: FakeOptions = {}): Promise<string> {
  const script = join(dir, "fake-conveno.mjs");
  const cfg = { out: opts.out ?? {}, hang: opts.hang ?? [] };
  await writeFile(
    script,
    `const fs=process.getBuiltinModule("node:fs");
const cfg=${JSON.stringify(cfg)};
let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{
const i=JSON.parse(s);const e=i.hook_event_name;
fs.appendFileSync(${JSON.stringify(EVENTS_FILE())},s+"\\n");
if(cfg.out[e]!==undefined)process.stdout.write(cfg.out[e]);
if(cfg.hang.includes(e)){fs.appendFileSync(${JSON.stringify(HUNG_PIDS_FILE())},process.pid+"\\n");process.on("SIGTERM",()=>{fs.appendFileSync(${JSON.stringify(STOPPED_FILE())},"1");process.exit(0);});setInterval(()=>{},1000);}
});\n`,
  );
  return script;
}

async function ran(name?: string): Promise<HookRun[]> {
  if (!existsSync(EVENTS_FILE())) return [];
  const all = (await readFile(EVENTS_FILE(), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as HookRun);
  return name ? all.filter((r) => r.hook_event_name === name) : all;
}

async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 120 && !(await check()); i++) await new Promise((r) => setTimeout(r, 25));
}

const pause = (ms = 250) => new Promise((r) => setTimeout(r, ms));

interface Prompt {
  sessionID: string;
  text: string;
  delivery?: string;
  id?: string;
  metadata?: unknown;
}

interface SessionInfo {
  id: string;
  parentID?: string;
  location: { directory: string };
  time?: { busy?: number; idle?: number };
}

function v2Context() {
  const prompts: Prompt[] = [];
  const attempts: Prompt[] = [];
  const titles: Array<{ sessionID: string; title: string }> = [];
  const hooks: Record<string, (e: never) => Promise<void>> = {};
  let promptFn: (p: Prompt, attempt: number) => void = () => undefined;
  let sessions: SessionInfo[] = [];
  let push: (e: unknown) => void = () => undefined;
  const ctx = {
    location: { directory: "/here" },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        ...(sessionID === "sub" ? { parentID: "ses_main" } : {}),
        location: { directory: sessionID === "elsewhere" ? "/other" : "/here" },
      }),
      list: async () => ({ data: sessions }),
      prompt: async (p: Prompt) => {
        attempts.push(p);
        promptFn(p, attempts.length);
        prompts.push(p);
      },
      update: async (u: { sessionID: string; title: string }) => {
        titles.push(u);
      },
      hook: async (name: string, cb: (e: never) => Promise<void>) => {
        hooks[name] = cb;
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
    attempts,
    titles,
    hooks,
    onPrompt: (fn: typeof promptFn) => (promptFn = fn),
    setSessions: (list: SessionInfo[]) => (sessions = list),
    push: (e: unknown) => push(e),
    ended: (sessionID = "ses_main") =>
      push({ type: "session.execution.succeeded", data: { sessionID } }),
  };
}

async function load(opts: FakeOptions = {}) {
  const script = await fakeConveno(opts);
  const file = join(dir, "conveno.mjs");
  await writeFile(file, pluginSource([process.execPath, script]));
  return (await import(`${file}?${Math.random()}`)).default;
}

const WAKE = "#conveno-ids m1,m2\nWAKE";

describe("OpenCode 2 plugin: idle hook, queue delivery and title", () => {
  it("registers experimental.idle and admits waiting messages with delivery queue", async () => {
    const plugin = await load({ out: { Idle: "CONTINUE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.hooks["experimental.idle"] !== undefined);
    const idle = t.hooks["experimental.idle"] as (e: { sessionID: string }) => Promise<void>;
    await idle({ sessionID: "ses_main" });
    await idle({ sessionID: "sub" });
    expect(t.prompts).toEqual([{ sessionID: "ses_main", text: "CONTINUE", delivery: "queue" }]);
    expect((await ran("Idle")).map((r) => r.sessionID)).toEqual(["ses_main"]);
    cleanup();
  });

  it("admits nothing from the idle hook when nothing is waiting", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await (t.hooks["experimental.idle"] as (e: { sessionID: string }) => Promise<void>)({
      sessionID: "ses_main",
    });
    expect(t.prompts).toEqual([]);
    cleanup();
  });

  it("wakes an idle session with delivery queue", async () => {
    const plugin = await load({ out: { Listen: "WAKE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    expect(t.prompts).toEqual([{ sessionID: "ses_main", text: "WAKE", delivery: "queue" }]);
    cleanup();
  });

  it("ignores sub-agent and other-folder sessions", async () => {
    const plugin = await load({ out: { Idle: "CONTINUE", Listen: "WAKE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended("sub");
    t.ended("elsewhere");
    await pause();
    expect(t.prompts).toEqual([]);
    expect(await ran("Idle")).toEqual([]);
    expect(await ran("Listen")).toEqual([]);
    cleanup();
  });

  it("sets the title to the Conveno name once, not on every turn end", async () => {
    const plugin = await load({ out: { Title: "alice" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.titles.length > 0);
    t.ended();
    await pause(300);
    expect(t.titles).toEqual([{ sessionID: "ses_main", title: "alice" }]);
    cleanup();
  });

  it("steers a wake that arrives after a new execution started", async () => {
    const plugin = await load({ out: { Listen: "WAKE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    // The end handler is still starting Listen when the next execution begins. The wake handed
    // its messages over, so they go into the running execution.
    t.ended();
    t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]?.delivery).toBe("steer");
    cleanup();
  });

  it("steers a retry when the session turned busy in the meantime", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    t.onPrompt((_p, attempt) => {
      if (attempt === 1) {
        t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
        throw new Error("socket hang up");
      }
    });
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    expect(t.attempts.map((p) => p.delivery)).toEqual(["queue", "steer"]);
    expect(t.attempts[1]?.id).toBe(t.attempts[0]?.id);
    cleanup();
  });

  it("still works on a server without the session hook", async () => {
    const plugin = await load({ out: { Listen: "WAKE" } });
    const t = v2Context();
    (t.ctx.session as { hook?: unknown }).hook = undefined;
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]?.delivery).toBe("queue");
    cleanup();
  });
});

describe("OpenCode 2 plugin: the listener", () => {
  it("stops the listener when a new execution starts", async () => {
    const plugin = await load({ hang: ["Listen"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await ran("Listen")).length > 0);
    expect(hungStopped()).toBe(false);
    t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    cleanup();
  });

  it("sends its own process id to every hook", async () => {
    const plugin = await load({ hang: ["Listen"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await ran("Listen")).length > 0);
    const runs = await ran();
    expect(runs.length).toBeGreaterThan(0);
    for (const r of runs) expect(r.hostPid).toBe(process.pid);
    cleanup();
  });

  it("stops the listener when the plugin is unloaded", async () => {
    const plugin = await load({ hang: ["Listen"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await ran("Listen")).length > 0);
    cleanup();
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
  });
});

describe("OpenCode 2 plugin: prompt ids and metadata", () => {
  it("sends a stable msg_conveno_ id and metadata, with the text after the ids line", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    const first = t.prompts[0];
    expect(first?.id).toMatch(/^msg_conveno_[0-9a-f]{32}$/);
    expect(first?.metadata).toEqual({ conveno: { ids: ["m1", "m2"] } });
    expect(first?.text).toBe("WAKE");
    expect(first?.sessionID).toBe("ses_main");

    // The same session and ids give the same id again.
    t.ended();
    await until(() => t.prompts.length > 1);
    expect(t.prompts[1]?.id).toBe(first?.id);

    // Another session gets another id.
    t.ended("ses_other");
    await until(() => t.prompts.length > 2);
    expect(t.prompts[2]?.sessionID).toBe("ses_other");
    expect(t.prompts[2]?.id).toMatch(/^msg_conveno_[0-9a-f]{32}$/);
    expect(t.prompts[2]?.id).not.toBe(first?.id);
    cleanup();
  });

  it("sends a prompt without ids or metadata when the hook printed no ids line", async () => {
    const plugin = await load({ out: { Listen: "WAKE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]).not.toHaveProperty("id");
    expect(t.prompts[0]).not.toHaveProperty("metadata");
    cleanup();
  });
});

describe("OpenCode 2 plugin: failed prompts", () => {
  it("retries a transient failure with the same id and does not requeue", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    t.onPrompt((_p, attempt) => {
      if (attempt === 1) throw new Error("socket hang up");
    });
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    expect(t.attempts).toHaveLength(2);
    expect(t.attempts[0]?.id).toMatch(/^msg_conveno_/);
    expect(t.attempts[1]?.id).toBe(t.attempts[0]?.id);
    expect(t.prompts).toHaveLength(1);
    await pause();
    expect(await ran("Requeue")).toEqual([]);
    cleanup();
  });

  for (const tag of ["Session.NotFoundError", "Session.PromptConflictError"]) {
    it(`a definite rejection (${tag}) requeues the ids and does not retry`, async () => {
      const plugin = await load({ out: { Listen: WAKE } });
      const t = v2Context();
      t.onPrompt(() => {
        throw Object.assign(new Error("rejected"), { _tag: tag });
      });
      const cleanup = plugin.setup(t.ctx);
      t.ended();
      await until(async () => (await ran("Requeue")).length > 0);
      const requeue = await ran("Requeue");
      expect(requeue).toHaveLength(1);
      expect(requeue[0]?.ids).toEqual(["m1", "m2"]);
      expect(requeue[0]?.sessionID).toBe("ses_main");
      await pause(400);
      expect(t.attempts).toHaveLength(1);
      expect(t.prompts).toEqual([]);
      cleanup();
    });
  }
});

describe("OpenCode 2 plugin: inbox events", () => {
  async function sent() {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    return { t, cleanup, id: t.prompts[0]?.id as string };
  }

  it("session.inbox.delivered of our id runs Delivered with the ids", async () => {
    const { t, cleanup, id } = await sent();
    t.push({ type: "session.inbox.delivered", data: { sessionID: "ses_main", inboxID: id } });
    await until(async () => (await ran("Delivered")).length > 0);
    const delivered = await ran("Delivered");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.ids).toEqual(["m1", "m2"]);
    expect(delivered[0]?.sessionID).toBe("ses_main");
    // The item is no longer pending: a second event does nothing.
    t.push({ type: "session.inbox.delivered", data: { sessionID: "ses_main", inboxID: id } });
    await pause();
    expect(await ran("Delivered")).toHaveLength(1);
    cleanup();
  });

  it("session.inbox.cancelled runs Requeue with the ids", async () => {
    const { t, cleanup, id } = await sent();
    t.push({ type: "session.inbox.cancelled", data: { sessionID: "ses_main", inboxID: id } });
    await until(async () => (await ran("Requeue")).length > 0);
    const requeue = await ran("Requeue");
    expect(requeue).toHaveLength(1);
    expect(requeue[0]?.ids).toEqual(["m1", "m2"]);
    cleanup();
  });

  it("events for unknown inbox ids do nothing", async () => {
    const { t, cleanup } = await sent();
    t.push({
      type: "session.inbox.delivered",
      data: { sessionID: "ses_main", inboxID: "msg_user_1" },
    });
    t.push({
      type: "session.inbox.cancelled",
      data: { sessionID: "ses_main", inboxID: "msg_user_2" },
    });
    await pause();
    expect(await ran("Delivered")).toEqual([]);
    expect(await ran("Requeue")).toEqual([]);
    cleanup();
  });
});

describe("OpenCode 2 plugin: a prompt from the user", () => {
  const started = (sessionID = "ses_main") => ({
    type: "session.execution.started",
    data: { sessionID },
  });
  const promptHook = (t: ReturnType<typeof v2Context>) =>
    t.hooks.prompt as unknown as (e: { sessionID: string; metadata?: unknown }) => Promise<void>;

  it("runs Start when its execution starts", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await promptHook(t)({ sessionID: "ses_main" });
    expect(await ran("Start")).toEqual([]);
    t.push(started());
    await until(async () => (await ran("Start")).length > 0);
    const start = await ran("Start");
    expect(start).toHaveLength(1);
    expect(start[0]).toMatchObject({ sessionID: "ses_main", directory: "/here" });
    cleanup();
  });

  it("does not run Start for a prompt that carries Conveno metadata", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await promptHook(t)({ sessionID: "ses_main", metadata: { conveno: { ids: ["m1"] } } });
    t.push(started());
    await pause();
    expect(await ran("Start")).toEqual([]);
    cleanup();
  });

  it("runs Start right away when the session is already busy", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(started());
    await pause(100);
    await promptHook(t)({ sessionID: "ses_main" });
    await until(async () => (await ran("Start")).length > 0);
    expect(await ran("Start")).toHaveLength(1);
    // The execution that was already running does not start another chain.
    t.push(started());
    await pause();
    expect(await ran("Start")).toHaveLength(1);
    cleanup();
  });

  it("does not run Start for a sub-agent session", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await promptHook(t)({ sessionID: "sub" });
    t.push(started("sub"));
    await pause();
    expect(await ran("Start")).toEqual([]);
    cleanup();
  });
});

describe("OpenCode 2 plugin: re-arm at setup", () => {
  const info = (over: Partial<SessionInfo> = {}): SessionInfo => ({
    id: "ses_a",
    location: { directory: "/here" },
    time: { busy: 3, idle: 5 },
    ...over,
  });

  it("re-arms an idle top-level session of the folder and sends what Rearm prints", async () => {
    const plugin = await load({ out: { Rearm: "#conveno-ids m1\nWAKE" } });
    const t = v2Context();
    t.setSessions([info()]);
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.prompts.length > 0);
    const rearm = await ran("Rearm");
    expect(rearm).toHaveLength(1);
    expect(rearm[0]).toMatchObject({ sessionID: "ses_a", directory: "/here" });
    expect(t.prompts[0]).toMatchObject({
      sessionID: "ses_a",
      text: "WAKE",
      metadata: { conveno: { ids: ["m1"] } },
    });
    expect(t.prompts[0]?.id).toMatch(/^msg_conveno_[0-9a-f]{32}$/);
    cleanup();
  });

  it("arms a session that has never been busy", async () => {
    const plugin = await load({ hang: ["Rearm"] });
    const t = v2Context();
    t.setSessions([info({ time: {} })]);
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Rearm")).length > 0);
    expect(await ran("Rearm")).toHaveLength(1);
    cleanup();
  });

  it("does not arm a busy session", async () => {
    const plugin = await load();
    const t = v2Context();
    t.setSessions([info({ time: { busy: 9, idle: 3 } })]);
    const cleanup = plugin.setup(t.ctx);
    await pause();
    expect(await ran("Rearm")).toEqual([]);
    cleanup();
  });

  it("does not arm a session of another folder or a sub-agent", async () => {
    const plugin = await load();
    const t = v2Context();
    t.setSessions([info({ location: { directory: "/other" } })]);
    const cleanup = plugin.setup(t.ctx);
    await pause();
    expect(await ran("Rearm")).toEqual([]);
    cleanup();
    const t2 = v2Context();
    t2.setSessions([info({ parentID: "ses_main" })]);
    const cleanup2 = plugin.setup(t2.ctx);
    await pause();
    expect(await ran("Rearm")).toEqual([]);
    cleanup2();
  });

  it("does nothing when the folder has no session", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await pause();
    expect(await ran("Rearm")).toEqual([]);
    cleanup();
  });
});

describe("OpenCode 2 plugin: session lifecycle events", () => {
  for (const type of ["session.archived", "session.deleted"]) {
    it(`${type} runs Deleted`, async () => {
      const plugin = await load();
      const t = v2Context();
      const cleanup = plugin.setup(t.ctx);
      t.push({ type, data: { sessionID: "ses_main" } });
      await until(async () => (await ran("Deleted")).length > 0);
      const deleted = await ran("Deleted");
      expect(deleted).toHaveLength(1);
      expect(deleted[0]?.sessionID).toBe("ses_main");
      cleanup();
    });
  }

  it("session.moved to another folder for the listening session runs Deleted", async () => {
    const plugin = await load({ hang: ["Listen"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await ran("Listen")).length > 0);
    t.push({
      type: "session.moved",
      data: { sessionID: "ses_main", location: { directory: "/other" } },
    });
    await until(async () => (await ran("Deleted")).length > 0);
    expect((await ran("Deleted"))[0]?.sessionID).toBe("ses_main");
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    cleanup();
  });

  it("session.moved to another folder for an unrelated session does nothing", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push({
      type: "session.moved",
      data: { sessionID: "ses_main", location: { directory: "/other" } },
    });
    await pause();
    expect(await ran("Deleted")).toEqual([]);
    cleanup();
  });

  it("session.moved into the folder runs Rearm", async () => {
    const plugin = await load({ out: { Rearm: "#conveno-ids m1\nWAKE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push({
      type: "session.moved",
      data: { sessionID: "ses_main", location: { directory: "/here" } },
    });
    await until(() => t.prompts.length > 0);
    const rearm = await ran("Rearm");
    expect(rearm).toHaveLength(1);
    expect(rearm[0]?.sessionID).toBe("ses_main");
    expect(t.prompts[0]).toMatchObject({ sessionID: "ses_main", text: "WAKE" });
    cleanup();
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
