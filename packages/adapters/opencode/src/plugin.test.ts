import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opencodeAdapter } from "./index.js";
import { pluginSource, tuiPluginSource } from "./plugin.js";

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
  /** Start the stand-in through a .cmd wrapper, like the `conveno` shim npm writes on Windows. */
  viaCmd?: boolean;
}

interface HookRun {
  hook_event_name: string;
  sessionID: string;
  directory: string;
  ids?: string[];
  hostPid?: number;
  tuiPid?: number;
  state?: string;
  kind?: string;
  request?: Record<string, unknown>;
  canAnswer?: boolean;
  needId?: string;
  reason?: string;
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
  for (let i = 0; i < 400 && !(await check()); i++) await new Promise((r) => setTimeout(r, 25));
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

interface ContextOptions {
  /** Leave out `ctx.permission.reply` and `ctx.session.form.reply`, as before OpenCode 2.4.5. */
  noPermission?: boolean;
  noForm?: boolean;
  permissions?: unknown[];
  forms?: unknown[];
}

function v2Context(opts: ContextOptions = {}) {
  const permissionReplies: unknown[] = [];
  const formReplies: unknown[] = [];
  const prompts: Prompt[] = [];
  const attempts: Prompt[] = [];
  const titles: Array<{ sessionID: string; title: string }> = [];
  const hooks: Record<string, (e: never) => Promise<void>> = {};
  let promptFn: (p: Prompt, attempt: number) => void | Promise<void> = () => undefined;
  let sessions: SessionInfo[] = [];
  let push: (e: unknown) => void = () => undefined;
  const ctx: Record<string, unknown> & { session: Record<string, unknown> } = {
    location: { directory: "/here" },
    ...(opts.noPermission
      ? {}
      : {
          permission: {
            reply: async (r: unknown) => void permissionReplies.push(r),
            list: async () => opts.permissions ?? [],
          },
        }),
    session: {
      ...(opts.noForm
        ? {}
        : {
            form: {
              reply: async (r: unknown) => void formReplies.push(r),
              list: async () => opts.forms ?? [],
            },
          }),
      get: async ({ sessionID }: { sessionID: string }) => ({
        id: sessionID,
        ...(sessionID === "sub" ? { parentID: "ses_main" } : {}),
        location: { directory: sessionID === "elsewhere" ? "/other" : "/here" },
      }),
      list: async () => ({ data: sessions }),
      prompt: async (p: Prompt) => {
        attempts.push(p);
        await promptFn(p, attempts.length);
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
    permissionReplies,
    formReplies,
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
  let command = [process.execPath, script];
  if (opts.viaCmd) {
    const shim = join(dir, "fake-conveno.cmd");
    await writeFile(shim, `@"${process.execPath}" "${script}" %*\r\n`);
    command = [shim];
  }
  await writeFile(file, pluginSource(command));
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
  // The hook runs under cmd.exe here, so killing only the child would leave the listener running.
  it.runIf(process.platform === "win32")(
    "stops the whole listener process tree when conveno runs through a .cmd wrapper",
    async () => {
      const plugin = await load({ hang: ["Listen"], viaCmd: true });
      const t = v2Context();
      const cleanup = plugin.setup(t.ctx);
      t.ended();
      await until(async () => (await ran("Listen")).length > 0);
      await until(() => existsSync(HUNG_PIDS_FILE()));
      expect(hungStopped()).toBe(false);
      t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
      await until(() => hungStopped());
      expect(hungStopped()).toBe(true);
      cleanup();
    },
  );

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

  it("session.inbox.delivered of our id runs Report delivered with the ids, once", async () => {
    const { t, cleanup, id } = await sent();
    t.push({ type: "session.inbox.delivered", data: { sessionID: "ses_main", inboxID: id } });
    await until(async () => (await ran("Report")).some((r) => r.state === "delivered"));
    const delivered = (await ran("Report")).filter((r) => r.state === "delivered");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.ids).toEqual(["m1", "m2"]);
    expect(delivered[0]?.sessionID).toBe("ses_main");
    // The item is no longer pending: a second event does nothing.
    t.push({ type: "session.inbox.delivered", data: { sessionID: "ses_main", inboxID: id } });
    await pause();
    expect((await ran("Report")).filter((r) => r.state === "delivered")).toHaveLength(1);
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
    // Nothing for the unknown ids, and no held report for a wake of an idle session.
    expect(await ran("Report")).toEqual([]);
    expect(await ran("Requeue")).toEqual([]);
    cleanup();
  });
});

describe("OpenCode 2 plugin: delivery reports", () => {
  const states = async () => (await ran("Report")).map((r) => r.state);
  const delivered = (id: string | undefined) => ({
    type: "session.inbox.delivered",
    data: { sessionID: "ses_main", inboxID: id },
  });

  it("does not report held for a wake of an idle session, only delivered", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(() => t.prompts.length > 0);
    await pause(300);
    expect(await ran("Report")).toEqual([]);
    t.push(delivered(t.prompts[0]?.id));
    await until(async () => (await states()).length > 0);
    expect(await states()).toEqual(["delivered"]);
    cleanup();
  });

  it("does not report held for a prompt queued at the end of a turn, only delivered", async () => {
    const plugin = await load({ out: { Idle: WAKE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.hooks["experimental.idle"] !== undefined);
    await (t.hooks["experimental.idle"] as (e: { sessionID: string }) => Promise<void>)({
      sessionID: "ses_main",
    });
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]?.delivery).toBe("queue");
    await pause(300);
    expect(await ran("Report")).toEqual([]);
    t.push(delivered(t.prompts[0]?.id));
    await until(async () => (await states()).length > 0);
    await pause();
    expect(await states()).toEqual(["delivered"]);
    cleanup();
  });

  it("reports held and then delivered, in that order, for a prompt steered into a running turn", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    t.push({ type: "session.execution.started", data: { sessionID: "ses_main" } });
    await until(() => t.prompts.length > 0);
    expect(t.prompts[0]?.delivery).toBe("steer");
    await until(async () => (await states()).length > 0);
    t.push(delivered(t.prompts[0]?.id));
    await until(async () => (await states()).length >= 2);
    expect(await states()).toEqual(["held", "delivered"]);
    cleanup();
  });

  it("does not report held when delivered arrives before the prompt call returns", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    t.onPrompt(async (p) => {
      t.push(delivered(p.id));
      await pause(150);
    });
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await states()).length > 0);
    await pause(300);
    expect(await states()).toEqual(["delivered"]);
    cleanup();
  });

  it("a definite rejection requeues and reports nothing", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    t.onPrompt(() => {
      throw Object.assign(new Error("rejected"), { _tag: "Session.NotFoundError" });
    });
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    await until(async () => (await ran("Requeue")).length > 0);
    await pause();
    expect(await ran("Report")).toEqual([]);
    cleanup();
  });

  it("reports unknown, and does not requeue, when every retry failed", async () => {
    const plugin = await load({ out: { Listen: WAKE } });
    const t = v2Context();
    t.onPrompt(() => {
      throw new Error("socket hang up");
    });
    const cleanup = plugin.setup(t.ctx);
    t.ended();
    // The retries wait 250ms, 1s and 3s.
    await until(async () => (await ran("Report")).length > 0);
    expect(t.attempts).toHaveLength(4);
    expect(new Set(t.attempts.map((p) => p.id)).size).toBe(1);
    const reports = await ran("Report");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ state: "unknown", ids: ["m1", "m2"] });
    expect(await ran("Requeue")).toEqual([]);
    cleanup();
  }, 15_000);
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

  it("steers what Start prints (held notices) into the turn the user started", async () => {
    const plugin = await load({ out: { Start: "#conveno-ids n1\nNOTICE" } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    await promptHook(t)({ sessionID: "ses_main" });
    t.push(started());
    await until(() => t.prompts.length > 0);
    expect(t.prompts).toHaveLength(1);
    expect(t.prompts[0]).toMatchObject({
      sessionID: "ses_main",
      text: "NOTICE",
      delivery: "steer",
      metadata: { conveno: { ids: ["n1"] } },
    });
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

  it("re-arms the newest sessions of the folder, each with a listener of its own", async () => {
    const plugin = await load({ hang: ["Rearm"] });
    const t = v2Context();
    t.setSessions([
      info({ id: "ses_a" }),
      info({ id: "ses_b" }),
      info({ id: "ses_c", time: { busy: 9, idle: 3 } }),
    ]);
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Rearm")).length > 1);
    expect((await ran("Rearm")).map((r) => r.sessionID).sort()).toEqual(["ses_a", "ses_b"]);
    // A turn ending in one session leaves the other's listener alone: one of the two still runs.
    t.ended("ses_a");
    await until(async () => (await ran("Idle")).length > 0);
    await pause(200);
    const alive = readFileSync(HUNG_PIDS_FILE(), "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number)
      .filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
    expect(alive).toHaveLength(1);
    cleanup();
    await until(() => hungStopped());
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

describe("OpenCode 2 plugin: needs you", () => {
  const PERMISSION = {
    id: "per_1",
    sessionID: "ses_main",
    action: "bash",
    resources: ["ls"],
    save: ["bash:ls"],
  };
  const FORM = {
    id: "frm_x",
    sessionID: "ses_main",
    title: "Questions",
    metadata: { kind: "question" },
    fields: [
      {
        key: "q0",
        title: "Pick a color",
        type: "string",
        options: [{ value: "Red" }, { value: "Blue" }],
        custom: true,
      },
    ],
  };
  const asked = (data: Record<string, unknown> = PERMISSION) => ({
    type: "permission.asked",
    data,
  });
  const created = (form: Record<string, unknown> = FORM) => ({
    type: "form.created",
    data: { form },
  });
  const settledRuns = () => ran("Settled");
  const ONCE = '{"permission":{"decision":"once"}}';

  it("permission.asked of a top-level session runs Ask and replies with the answer", async () => {
    const plugin = await load({ out: { Ask: ONCE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    await until(() => t.permissionReplies.length > 0);
    const run = (await ran("Ask"))[0];
    expect(run).toMatchObject({
      sessionID: "ses_main",
      directory: "/here",
      kind: "permission",
      request: PERMISSION,
      canAnswer: true,
    });
    expect(t.permissionReplies).toEqual([
      { sessionID: "ses_main", requestID: "per_1", decision: "once" },
    ]);
    // Answered from Conveno: the later permission.replied is not a settle.
    t.push({ type: "permission.replied", data: { requestID: "per_1" } });
    await pause();
    expect(await settledRuns()).toEqual([]);
    cleanup();
  });

  it("an answer from OpenCode's window runs Settled and stops the Ask child", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    await until(async () => (await ran("Ask")).length > 0);
    t.push({ type: "permission.replied", data: { requestID: "per_1" } });
    await until(async () => (await settledRuns()).length > 0);
    expect((await settledRuns())[0]).toMatchObject({
      sessionID: "ses_main",
      needId: "per_1",
      reason: "answered_elsewhere",
    });
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    expect(t.permissionReplies).toEqual([]);
    cleanup();
  });

  it("is not answerable here without ctx.permission.reply", async () => {
    const plugin = await load();
    const t = v2Context({ noPermission: true });
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    await until(async () => (await ran("Ask")).length > 0);
    expect((await ran("Ask"))[0]?.canAnswer).toBe(false);
    cleanup();
  });

  it("does not ask twice for the same request", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    t.push(asked());
    await until(async () => (await ran("Ask")).length > 0);
    await pause();
    expect(await ran("Ask")).toHaveLength(1);
    cleanup();
  });

  it("form.created runs Ask with kind form; canAnswer follows ctx.session.form.reply", async () => {
    const plugin = await load();
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(created());
    await until(async () => (await ran("Ask")).length > 0);
    expect((await ran("Ask"))[0]).toMatchObject({
      kind: "form",
      request: FORM,
      canAnswer: true,
      sessionID: "ses_main",
    });
    cleanup();

    const old = v2Context({ noForm: true });
    const cleanup2 = plugin.setup(old.ctx);
    old.push(created({ ...FORM, id: "frm_y" }));
    await until(async () => (await ran("Ask")).length > 1);
    expect((await ran("Ask"))[1]).toMatchObject({ kind: "form", canAnswer: false });
    cleanup2();
  });

  it("replies to a form with the answer Ask printed", async () => {
    const plugin = await load({ out: { Ask: '{"form":{"answer":{"q0":"Blue"}}}' } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(created());
    await until(() => t.formReplies.length > 0);
    expect(t.formReplies).toEqual([
      { sessionID: "ses_main", formID: "frm_x", answer: { q0: "Blue" } },
    ]);
    t.push({ type: "form.replied", data: { id: "frm_x" } });
    await pause();
    expect(await settledRuns()).toEqual([]);
    cleanup();
  });

  it("form.cancelled runs Settled with reason cancelled", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(created());
    await until(async () => (await ran("Ask")).length > 0);
    t.push({ type: "form.cancelled", data: { id: "frm_x" } });
    await until(async () => (await settledRuns()).length > 0);
    expect((await settledRuns())[0]).toMatchObject({ needId: "frm_x", reason: "cancelled" });
    cleanup();
  });

  it("form.replied from OpenCode's window runs Settled answered_elsewhere", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(created());
    await until(async () => (await ran("Ask")).length > 0);
    t.push({ type: "form.replied", data: { id: "frm_x" } });
    await until(async () => (await settledRuns()).length > 0);
    expect((await settledRuns())[0]).toMatchObject({
      needId: "frm_x",
      reason: "answered_elsewhere",
    });
    cleanup();
  });

  it("a subagent's request is shown on the root session and answered on the subagent", async () => {
    const plugin = await load({ out: { Ask: ONCE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked({ ...PERMISSION, sessionID: "sub" }));
    await until(() => t.permissionReplies.length > 0);
    expect((await ran("Ask"))[0]?.sessionID).toBe("ses_main");
    expect(t.permissionReplies).toEqual([
      { sessionID: "sub", requestID: "per_1", decision: "once" },
    ]);
    cleanup();
  });

  it("a request from another directory runs nothing", async () => {
    const plugin = await load({ out: { Ask: ONCE } });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked({ ...PERMISSION, sessionID: "elsewhere" }));
    t.push(created({ ...FORM, sessionID: "elsewhere" }));
    await pause();
    expect(await ran("Ask")).toEqual([]);
    expect(t.permissionReplies).toEqual([]);
    cleanup();
  });

  it("session.deleted of the root settles its open needs with cancelled", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    t.push(created());
    await until(async () => (await ran("Ask")).length > 1);
    t.push({ type: "session.deleted", data: { sessionID: "ses_main" } });
    await until(async () => (await settledRuns()).length > 1);
    const settled = await settledRuns();
    expect(settled.map((r) => [r.needId, r.reason]).sort()).toEqual([
      ["frm_x", "cancelled"],
      ["per_1", "cancelled"],
    ]);
    await until(async () => (await ran("Deleted")).length > 0);
    expect(await ran("Deleted")).toHaveLength(1);
    cleanup();
  });

  it("announces the permissions and forms already waiting at setup", async () => {
    const plugin = await load();
    const t = v2Context({
      permissions: [{ ...PERMISSION, id: "per_9", sessionID: "ses_a" }],
      forms: [{ ...FORM, id: "frm_9", sessionID: "ses_a" }],
    });
    t.setSessions([{ id: "ses_a", location: { directory: "/here" }, time: { busy: 3, idle: 5 } }]);
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Ask")).length >= 2);
    const runs = await ran("Ask");
    expect(runs.map((r) => [r.kind, r.request?.id, r.sessionID]).sort()).toEqual([
      ["form", "frm_9", "ses_a"],
      ["permission", "per_9", "ses_a"],
    ]);
    cleanup();
  });

  it("stops the Ask children when the plugin is unloaded", async () => {
    const plugin = await load({ hang: ["Ask"] });
    const t = v2Context();
    const cleanup = plugin.setup(t.ctx);
    t.push(asked());
    await until(async () => (await ran("Ask")).length > 0);
    cleanup();
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    expect(await settledRuns()).toEqual([]);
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

interface TuiContextOptions {
  route?: { type: string; sessionID?: string };
  model?: { providerID: string; modelID: string; variant?: string } | undefined;
  /** Make `session.create` fail. */
  createFails?: boolean;
  /** Make `session.prompt` fail: with a rejection (a tagged error) or, by count, a transient error. */
  promptError?: (attempt: number) => unknown;
}

function tuiContext(opts: TuiContextOptions = {}) {
  let route: { type: string; sessionID?: string } = opts.route ?? { type: "home" };
  const calls: string[] = [];
  const created: unknown[] = [];
  const prompts: Prompt[] = [];
  const navigated: unknown[] = [];
  const keys = new Set<() => void>();
  let attempts = 0;
  const ctx = {
    location: { directory: "/here" },
    renderer: {
      keyInput: {
        on: (_: string, fn: () => void) => void keys.add(fn),
        off: (_: string, fn: () => void) => void keys.delete(fn),
      },
    },
    data: { session: { root: (id: string) => (id === "sub" ? "ses_main" : id) } },
    ui: {
      router: {
        current: () => route,
        navigate: (d: { type: string; sessionID?: string }) => {
          calls.push("navigate");
          navigated.push(d);
          route = d;
        },
      },
      model: {
        current: () => ("model" in opts ? opts.model : { providerID: "mock", modelID: "m1" }),
      },
    },
    client: {
      session: {
        create: async (body: unknown) => {
          calls.push("create");
          created.push(body);
          if (opts.createFails) throw new Error("down");
          return { data: { id: "ses_new" } };
        },
        prompt: async (p: Prompt) => {
          calls.push("prompt");
          attempts++;
          const err = opts.promptError?.(attempts);
          if (err) throw err;
          prompts.push(p);
        },
      },
    },
  };
  return {
    ctx,
    calls,
    created,
    prompts,
    navigated,
    keyPress: () => {
      for (const fn of keys) fn();
    },
    go: (r: { type: string; sessionID?: string }) => {
      route = r;
    },
    keyListeners: () => keys.size,
  };
}

async function loadTui(opts: FakeOptions = {}) {
  const script = await fakeConveno(opts);
  const file = join(dir, "conveno-tui.mjs");
  await writeFile(file, tuiPluginSource([process.execPath, script]));
  return (await import(`${file}?${Math.random()}`)).default;
}

describe("OpenCode 2 terminal plugin", () => {
  it("is a module whose default export is { id, setup }", async () => {
    const plugin = await loadTui();
    expect(plugin.id).toBe("conveno");
    expect(typeof plugin.setup).toBe("function");
  });

  it("tells the daemon where the window is, by its own process id", async () => {
    const plugin = await loadTui();
    const t = tuiContext();
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Window")).length > 0);
    const [first] = await ran("Window");
    expect(first).toMatchObject({ directory: "/here", tuiPid: process.pid, hostPid: process.pid });
    expect(first?.sessionID).toBeUndefined();
    // Moving into a session reports the conversation; a subagent's view reports its parent.
    t.go({ type: "session", sessionID: "sub" });
    await until(async () => (await ran("Window")).some((w) => w.sessionID !== undefined));
    expect((await ran("Window")).at(-1)?.sessionID).toBe("ses_main");
    cleanup();
  });

  it("listens while the window shows the home screen and stops when it leaves", async () => {
    const plugin = await loadTui({ hang: ["Listen"] });
    const t = tuiContext();
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Listen")).length > 0);
    const [listen] = await ran("Listen");
    expect(listen).toMatchObject({ directory: "/here", tuiPid: process.pid });
    expect(listen?.sessionID).toBeUndefined();
    expect(hungStopped()).toBe(false);
    t.go({ type: "session", sessionID: "ses_x" });
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    cleanup();
  });

  it("does not listen in a window that opens on a session", async () => {
    const plugin = await loadTui({ hang: ["Listen"] });
    const t = tuiContext({ route: { type: "session", sessionID: "ses_x" } });
    const cleanup = plugin.setup(t.ctx);
    await pause(900);
    expect(await ran("Listen")).toEqual([]);
    expect((await ran("Window"))[0]?.sessionID).toBe("ses_x");
    cleanup();
  });

  it("opens a session for a message, shows it and sends it as the first prompt", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext({ model: { providerID: "mock", modelID: "m1", variant: "high" } });
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.prompts.length > 0);
    expect(t.created).toEqual([
      {
        location: { directory: "/here" },
        agent: "build",
        model: { id: "m1", providerID: "mock", variant: "high" },
      },
    ]);
    expect(t.navigated).toEqual([{ type: "session", sessionID: "ses_new" }]);
    expect(t.prompts[0]).toMatchObject({
      sessionID: "ses_new",
      text: "WAKE",
      delivery: "queue",
      metadata: { conveno: { ids: ["m1", "m2"] } },
    });
    expect(t.prompts[0]?.id).toMatch(/^msg_conveno_[0-9a-f]{32}$/);
    // Created, then the daemon learns the conversation, then the window shows it, then the prompt.
    expect(t.calls).toEqual(["create", "navigate", "prompt"]);
    const windows = await ran("Window");
    expect(windows.some((w) => w.sessionID === "ses_new" && w.tuiPid === process.pid)).toBe(true);
    await until(async () => (await ran("Report")).length > 0);
    const [report] = await ran("Report");
    expect(report).toMatchObject({
      sessionID: "ses_new",
      ids: ["m1", "m2"],
      state: "delivered",
      tuiPid: process.pid,
    });
    cleanup();
  });

  it("makes a session without a model when the window has none selected", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext({ model: undefined });
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.prompts.length > 0);
    expect(t.created).toEqual([{ location: { directory: "/here" }, agent: "build" }]);
    cleanup();
  });

  it("waits until nobody has typed for two seconds", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext();
    // The key press comes just before the message does.
    const at = Date.now();
    const cleanup = plugin.setup(t.ctx);
    t.keyPress();
    await until(() => t.prompts.length > 0);
    expect(Date.now() - at).toBeGreaterThanOrEqual(1900);
    cleanup();
  });

  it("hands the messages back when the window left the home screen meanwhile", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext();
    const cleanup = plugin.setup(t.ctx);
    t.keyPress();
    // Typing starts a session of its own before the quiet time is over.
    await pause(700);
    t.go({ type: "session", sessionID: "ses_typed" });
    await until(async () => (await ran("Requeue")).length > 0);
    expect(t.calls).toEqual([]);
    const [requeue] = await ran("Requeue");
    expect(requeue).toMatchObject({ ids: ["m1", "m2"], tuiPid: process.pid });
    cleanup();
  });

  it("hands the messages back when no session can be created", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext({ createFails: true });
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Requeue")).length > 0);
    expect(t.calls).toEqual(["create"]);
    expect((await ran("Requeue"))[0]?.ids).toEqual(["m1", "m2"]);
    expect(t.navigated).toEqual([]);
    cleanup();
  });

  it("sends the same item again after a transient error", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext({ promptError: (n) => (n === 1 ? new Error("busy") : undefined) });
    const cleanup = plugin.setup(t.ctx);
    await until(() => t.prompts.length > 0);
    expect(t.prompts).toHaveLength(1);
    expect(await ran("Requeue")).toEqual([]);
    cleanup();
  });

  it("hands the messages back when the server refuses the prompt", async () => {
    const plugin = await loadTui({ out: { Listen: WAKE } });
    const t = tuiContext({ promptError: () => ({ _tag: "Session.NotFoundError" }) });
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Requeue")).length > 0);
    expect((await ran("Requeue"))[0]).toMatchObject({ sessionID: "ses_new", ids: ["m1", "m2"] });
    cleanup();
  });

  it("stops everything when the plugin unloads", async () => {
    const plugin = await loadTui({ hang: ["Listen"] });
    const t = tuiContext();
    const cleanup = plugin.setup(t.ctx);
    await until(async () => (await ran("Listen")).length > 0);
    expect(t.keyListeners()).toBe(1);
    cleanup();
    expect(t.keyListeners()).toBe(0);
    await until(() => hungStopped());
    expect(hungStopped()).toBe(true);
    const count = (await ran()).length;
    await pause(900);
    expect((await ran()).length).toBe(count);
  });

  it("does nothing, and does not throw, in a window with no folder or router", async () => {
    const plugin = await loadTui();
    expect(plugin.setup({})).toBeUndefined();
    expect(plugin.setup({ location: { directory: "/here" } })).toBeUndefined();
  });
});
