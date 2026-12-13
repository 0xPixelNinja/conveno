import {
  type Adapter,
  type ConfigChange,
  type Detection,
  dataPaths,
  type ProcessIo,
  readSettings,
  writeAccountTokens,
  writeSettings,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type TestCtx, testCtx } from "../../test-utils.js";
import { allowAdapterDownloads, createOnboardingDeps, needsOnboarding } from "./deps.js";

const change = {
  component: "mcp",
  kind: "add",
  path: "/x",
  before: null,
  after: "{}",
  description: "x",
} as ConfigChange;

function adapter(
  cli: CliKind,
  over: { installed?: boolean; plan?: ConfigChange[]; version?: string } = {},
): Adapter {
  const detection: Detection = {
    installed: over.installed ?? true,
    configPaths: [],
    ...(over.version ? { version: over.version } : {}),
  };
  return {
    cli,
    displayName: cli,
    deliveryTier: "next_turn",
    detect: async () => detection,
    plan: async () => over.plan ?? [],
    uninstallPlan: async () => [],
    hook: async () => ({ stdout: "", exitCode: 0 }),
  } as Adapter;
}

let ctx: TestCtx | undefined;
afterEach(async () => {
  await ctx?.cleanup();
  ctx = undefined;
});

describe("needsOnboarding", () => {
  it("is false when a tool already has Conveno's setup", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [change] }), adapter("codex")] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });

  it("is true when installed tools still need setup", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [change] })] });
    expect(await needsOnboarding(ctx)).toBe(true);
  });

  it("is true when no tool has Conveno, installed or not", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { installed: false, plan: [change] })] });
    expect(await needsOnboarding(ctx)).toBe(true);
  });

  it("is false when the setup is from an older Conveno (an upgrade does not reopen it)", async () => {
    const outdated = { ...change, kind: "update", before: "{}" } as ConfigChange;
    ctx = await testCtx({ adapters: [adapter("claude", { plan: [outdated] })] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });

  it("is false when the set-up tool's program is not on PATH right now", async () => {
    ctx = await testCtx({ adapters: [adapter("claude", { installed: false, plan: [] })] });
    expect(await needsOnboarding(ctx)).toBe(false);
  });
});

describe("helper adapters during setup", () => {
  it("allows fetching them with npx when Claude Code or Codex is set up and nothing was said", async () => {
    ctx = await testCtx({ adapters: [adapter("claude")] });
    const file = dataPaths(ctx.platform, ctx.dataDir).settings;
    allowAdapterDownloads(ctx, ["opencode", "grok"]);
    expect(readSettings(file).acpAdapterNpx).toBeUndefined();
    allowAdapterDownloads(ctx, ["claude", "codex"]);
    expect(readSettings(file).acpAdapterNpx).toBe(true);
  });

  it("keeps an earlier no", async () => {
    ctx = await testCtx({ adapters: [adapter("claude")] });
    const file = dataPaths(ctx.platform, ctx.dataDir).settings;
    writeSettings(file, { acpAdapterNpx: false });
    allowAdapterDownloads(ctx, ["codex"]);
    expect(readSettings(file).acpAdapterNpx).toBe(false);
  });

  it("is what prepareWorkers does first", async () => {
    ctx = await testCtx({ adapters: [adapter("claude")] });
    const file = dataPaths(ctx.platform, ctx.dataDir).settings;
    await createOnboardingDeps(ctx).prepareWorkers(["claude"], { start() {}, line() {} });
    expect(readSettings(file).acpAdapterNpx).toBe(true);
  });
});

describe("createOnboardingDeps", () => {
  it("detects the tools in display order with their state", async () => {
    ctx = await testCtx({
      adapters: [
        adapter("grok", { installed: false }),
        adapter("codex", { plan: [change] }),
        adapter("claude"),
        adapter("opencode", { version: "1.4.0" }),
      ],
    });
    const tools = await createOnboardingDeps(ctx).detect();
    expect(tools.map((t) => [t.cli, t.name, t.installed, t.connected])).toEqual([
      ["claude", "Claude Code", true, true],
      ["codex", "Codex", true, false],
      ["opencode", "OpenCode", true, true],
      // Its settings still carry Conveno's entry, so it counts as connected without its program.
      ["grok", "Grok Build", false, true],
    ]);
    // OpenCode 1.x is too old for Conveno, so an update is offered.
    expect(tools.find((t) => t.cli === "opencode")?.update).toEqual({ major: true });
    expect(tools.find((t) => t.cli === "grok")?.installable).toBe(true);
  });

  it("calls a Grok Build 2 version beta, like doctor does, and not a Grok Build 1 one", async () => {
    ctx = await testCtx({ adapters: [adapter("grok", { version: "2.0.13" })] });
    expect((await createOnboardingDeps(ctx).detect())[0]?.name).toBe("Grok Build (beta)");
    await ctx.cleanup();
    ctx = await testCtx({ adapters: [adapter("grok", { version: "1.0.120" })] });
    expect((await createOnboardingDeps(ctx).detect())[0]?.name).toBe("Grok Build");
  });

  it("lists optional setups that are still off", async () => {
    const a = {
      ...adapter("antigravity"),
      optional: [
        { id: "on", question: "a", enabled: async () => true },
        { id: "off", question: "b", enabled: async () => false },
      ],
    } as Adapter;
    ctx = await testCtx({ adapters: [a] });
    const [t] = await createOnboardingDeps(ctx).detect();
    expect(t?.options).toEqual([{ id: "off", question: "b" }]);
  });

  const io = (platform: NodeJS.Platform, rows: string): ProcessIo => ({
    platform,
    readFile: async () => "",
    run: async () => rows,
    jscript: async () => rows,
  });

  it("finds running tools by process name", async () => {
    ctx = await testCtx({
      processIo: io(
        "linux",
        "1 0 /usr/bin/zsh\n2 1 claude\n3 1 /opt/agy --foo\n4 1 node server.js\n",
      ),
    });
    expect(await createOnboardingDeps(ctx).running(["claude", "antigravity", "codex"])).toEqual([
      "claude",
      "antigravity",
    ]);
  });

  it("counts only the windows that run with this HOME (Linux)", async () => {
    ctx = await testCtx({
      env: { HOME: "/home/me" },
      processIo: {
        ...io("linux", "2 1 claude\n3 1 /opt/agy --foo\n"),
        readFile: async (path) => {
          if (path === "/proc/2/environ") return "HOME=/home/other\0PATH=/usr/bin\0";
          if (path === "/proc/3/environ") return "PATH=/usr/bin\0HOME=/home/me\0";
          throw new Error("EACCES");
        },
      },
    });
    expect(await createOnboardingDeps(ctx).running(["claude", "antigravity"])).toEqual([
      "antigravity",
    ]);
  });

  it("ignores Codex's managed app-server and OpenCode's service, which run with no window open", async () => {
    ctx = await testCtx({
      processIo: io(
        "linux",
        [
          "10 1 /usr/bin/codex app-server --managed-daemon",
          "11 1 codex app-server daemon",
          "12 1 /usr/bin/opencode serve --service",
          "13 1 claude mcp serve",
          "14 1 grok acp",
        ].join("\n"),
      ),
    });
    expect(
      await createOnboardingDeps(ctx).running(["codex", "opencode", "claude", "grok"]),
    ).toEqual([]);
  });

  it("still reports a window next to a background server", async () => {
    ctx = await testCtx({
      processIo: io(
        "linux",
        "10 1 codex app-server --managed-daemon\n20 1 /usr/bin/codex resume abc\n",
      ),
    });
    expect(await createOnboardingDeps(ctx).running(["codex"])).toEqual(["codex"]);
  });

  it("reads Windows command lines, quoted or not", async () => {
    ctx = await testCtx({
      platform: "win32",
      processIo: io(
        "win32",
        [
          '10 4 "C:\\Program Files\\Codex\\codex.exe" app-server --managed-daemon',
          "11 4 C:\\Users\\a b\\opencode.exe serve --service",
          '12 4 "C:\\x\\claude.exe" --resume 9',
          "13 4 explorer.exe",
        ].join("\r\n"),
      ),
    });
    expect(await createOnboardingDeps(ctx).running(["codex", "opencode", "claude"])).toEqual([
      "claude",
    ]);
  });

  it("answers none when the process list is unavailable", async () => {
    ctx = await testCtx({
      processIo: {
        platform: "linux",
        readFile: async () => "",
        run: async () => null,
      },
    });
    expect(await createOnboardingDeps(ctx).running(["claude"])).toEqual([]);
  });
});

describe("probing the tools", () => {
  const counted = async (
    exec: (cmd: string, args: string[]) => Promise<{ code: number; stdout: string }>,
  ) => {
    const calls: string[] = [];
    ctx = await testCtx({
      adapters: [adapter("claude"), adapter("codex")],
    });
    ctx.exec = (cmd, args) => {
      calls.push(`${cmd} ${args.join(" ")}`);
      return exec(cmd, args);
    };
    return calls;
  };

  it("asks every tool at once, and each tool once however often it is asked", async () => {
    const calls = await counted(async () => ({ code: 0, stdout: "1.0.0" }));
    if (!ctx) throw new Error("no ctx");
    const deps = createOnboardingDeps(ctx);
    await deps.probe(["claude", "codex"], {});
    await deps.probe(["claude", "codex"], {});
    expect(calls.sort()).toEqual(["claude --version", "codex --version"]);
    deps.resetProbes();
    await deps.probe(["claude"], {});
    expect(calls.filter((c) => c === "claude --version")).toHaveLength(2);
  });

  it("a tool that never answers does not hold the others, and stopping lets go at once", async () => {
    await counted((cmd) =>
      cmd === "codex"
        ? new Promise<never>(() => {})
        : Promise.resolve({ code: 0, stdout: "1.0.0" }),
    );
    if (!ctx) throw new Error("no ctx");
    const deps = createOnboardingDeps(ctx);
    const ctl = new AbortController();
    let finished = false;
    const all = deps.probe(["claude", "codex"], { signal: ctl.signal }).then(() => {
      finished = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(finished).toBe(false);
    ctl.abort();
    await all;
    expect(finished).toBe(true);
  });
});

describe("onboarding on a computer whose login ended", () => {
  const relay = (over: Record<string, unknown>) => ({
    state: "connected",
    device: { name: "Dev-PC" },
    peers: [],
    ...over,
  });
  const withDaemon = async (client: Record<string, unknown>) => {
    ctx = await testCtx({ connect: (async () => client) as never });
    return createOnboardingDeps(ctx);
  };

  it("is not signed in when the account server refuses the saved login", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 401 }));
    try {
      ctx = await testCtx();
      await writeAccountTokens(dataPaths(ctx.platform, ctx.dataDir).account, {
        accessToken: "a",
        refreshToken: "r",
        expiresAt: 4e12,
      });
      expect(await createOnboardingDeps(ctx).signedIn()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("goes to sign-in when the daemon reports the login as ended", async () => {
    const deps = await withDaemon({ "relay.status": async () => relay({ state: "logged_out" }) });
    expect(await deps.membership(new AbortController().signal)).toEqual({ kind: "signed_out" });
  });

  it("starts the list again for a former member instead of calling it the first computer", async () => {
    const answers = [
      relay({ conflict: { kind: "not_prefix", detail: "x", at: "t" } }),
      relay({ list: { head: "h", length: 1 } }),
    ];
    const reset = vi.fn(async () => ({ reset: true, newIdentity: false }));
    const deps = await withDaemon({
      "relay.status": async () => answers.shift() ?? answers[0],
      "devices.reset": reset,
    });
    expect(await deps.membership(new AbortController().signal)).toEqual({ kind: "first" });
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
