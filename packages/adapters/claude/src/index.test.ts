import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AdapterEnv,
  CLAUDE_PENDING_TURN_FOLDER,
  type ConfigChange,
  type ConvenoClient,
  claudeInboxNote,
  dataDir,
  dataPaths,
  formatHookContext,
  pendingTurn,
} from "@conveno/core";
import { type Message, newMessageId, newSessionId } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import claudeDefault, {
  claudeAdapter,
  HOOK_EVENTS,
  LISTEN_MAX_MS,
  LISTEN_TIMEOUT_SECONDS,
  NOTIFICATION_MATCHER,
  OUTPUT_MAX_CHARS,
  PERMISSION_HOOK_TIMEOUT_SECONDS,
  WAKE_LEAD,
} from "./index.js";
import { DENIED_HERE, needIdFor } from "./needs.js";

let home: string;

const textMessage = (text: string, over: { urgent?: boolean } = {}): Message =>
  ({
    kind: "text",
    body: { text },
    id: newMessageId(),
    from: newSessionId(),
    to: "orchestrator",
    urgent: over.urgent ?? false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  }) as Message;

const sess = (name: string) => ({ id: newSessionId(), name, cli: "claude" });

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "2.1.0 (Claude Code)\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});

const mcpPath = () => join(home, ".claude.json");
const settingsPath = () => join(home, ".claude", "settings.json");

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function apply(changes: ConfigChange[]) {
  for (const c of changes) {
    await mkdir(dirname(c.path), { recursive: true });
    await writeFile(c.path, c.after);
  }
}

const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8"));

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-claude-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("metadata", () => {
  it("is exported by name and as default", () => {
    expect(claudeDefault).toBe(claudeAdapter);
    expect(claudeAdapter.cli).toBe("claude");
    expect(claudeAdapter.deliveryTier).toBe("next_turn");
  });
});

describe("detect", () => {
  it("reports the version when claude runs", async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: "2.1.0 (Claude Code)\n" }));
    const d = await claudeAdapter.detect(env({ exec }));
    expect(exec).toHaveBeenCalledWith("claude", ["--version"]);
    expect(d).toMatchObject({ installed: true, version: "2.1.0", binary: "claude" });
    expect(d.configPaths).toEqual([mcpPath(), settingsPath()]);
  });

  it("reports not installed when exec fails or exits non-zero", async () => {
    const thrown = await claudeAdapter.detect(
      env({
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(thrown.installed).toBe(false);
    const nonZero = await claudeAdapter.detect(
      env({ exec: async () => ({ code: 1, stdout: "" }) }),
    );
    expect(nonZero.installed).toBe(false);
  });

  it("honors CLAUDE_CONFIG_DIR", async () => {
    const d = await claudeAdapter.detect(env({ env: { CLAUDE_CONFIG_DIR: join(home, "alt") } }));
    expect(d.configPaths).toEqual([
      join(home, "alt", ".claude.json"),
      join(home, "alt", "settings.json"),
    ]);
  });
});

describe("plan", () => {
  it("creates both files from nothing", async () => {
    const changes = await claudeAdapter.plan(env());
    expect(changes).toHaveLength(2);
    const [mcp, settings] = changes as [ConfigChange, ConfigChange];
    expect(mcp.before).toBeNull();
    expect(mcp.viaCommand).toEqual([
      "claude",
      "mcp",
      "add",
      "--scope",
      "user",
      "conveno",
      "--",
      "conveno",
      "mcp",
      "--cli",
      "claude",
    ]);
    expect(JSON.parse(mcp.after)).toEqual({
      mcpServers: {
        conveno: { type: "stdio", command: "conveno", args: ["mcp", "--cli", "claude"], env: {} },
      },
    });
    expect(settings.before).toBeNull();
    const hooks = JSON.parse(settings.after).hooks;
    // Exec form: no shell, so nothing is quoted on any platform.
    const listener = {
      type: "command",
      command: "conveno",
      args: ["hook", "claude", "Listen"],
      asyncRewake: true,
      timeout: 1_728_000,
    };
    const handler = (event: string) => ({
      type: "command",
      command: "conveno",
      args: ["hook", "claude", event],
      timeout: 5,
    });
    expect(hooks.SessionStart).toEqual([
      { hooks: [handler("SessionStart")] },
      { hooks: [listener] },
    ]);
    expect(hooks.UserPromptSubmit).toEqual([{ hooks: [handler("UserPromptSubmit")] }]);
    // No matcher: it runs after every tool call.
    expect(hooks.PostToolUse).toEqual([{ hooks: [handler("PostToolUse")] }]);
    expect(hooks.Stop).toEqual([{ hooks: [handler("Stop")] }, { hooks: [listener] }]);
    // The turn ends without a Stop when the conversation is left mid-turn.
    expect(hooks.SessionEnd).toEqual([{ hooks: [handler("SessionEnd")] }]);
  });

  it("treats a blank existing file as empty", async () => {
    await put(mcpPath(), "  \n");
    const changes = await claudeAdapter.plan(env());
    expect(changes[0]?.before).toBe("  \n");
  });

  it("keeps other MCP servers, other hooks and unrelated keys; preserves indent", async () => {
    await put(
      mcpPath(),
      `{\n    "numStartups": 3,\n    "mcpServers": {\n        "other": {"command": "x"}\n    },\n    "projects": {}\n}\n`,
    );
    await put(
      settingsPath(),
      JSON.stringify(
        {
          theme: "dark",
          hooks: {
            SessionStart: [
              { matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] },
            ],
            PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "lint" }] }],
          },
        },
        null,
        "\t",
      ),
    );
    const changes = await claudeAdapter.plan(env());
    const mcp = changes.find((c) => c.path === mcpPath()) as ConfigChange;
    expect(mcp.after.startsWith('{\n    "numStartups"')).toBe(true);
    expect(mcp.after.endsWith("}\n")).toBe(true);
    const mcpJson = JSON.parse(mcp.after);
    expect(mcpJson.numStartups).toBe(3);
    expect(mcpJson.mcpServers.other).toEqual({ command: "x" });
    expect(mcpJson.mcpServers.conveno).toBeDefined();

    const st = changes.find((c) => c.path === settingsPath()) as ConfigChange;
    expect(st.after).not.toMatch(/\n\s{2}"theme"/); // tab indentation kept
    expect(st.after.endsWith("\n")).toBe(false); // original had no trailing newline
    const j = JSON.parse(st.after);
    expect(j.theme).toBe("dark");
    expect(j.hooks.PreToolUse).toHaveLength(1);
    expect(j.hooks.SessionStart).toHaveLength(3);
    expect(j.hooks.SessionStart[0].hooks[0].command).toBe("echo hi");
  });

  it("allows Conveno's own tools: adds the rule to a new permissions block", async () => {
    await apply(await claudeAdapter.plan(env()));
    expect((await readJson(settingsPath())).permissions).toEqual({ allow: ["mcp__conveno"] });
  });

  it("adds the rule after the user's own allow rules and keeps them", async () => {
    await put(
      settingsPath(),
      JSON.stringify({ permissions: { allow: ["Bash(ls)"], deny: ["Read(.env)"] } }, null, 2),
    );
    await apply(await claudeAdapter.plan(env()));
    const j = await readJson(settingsPath());
    expect(j.permissions).toEqual({
      allow: ["Bash(ls)", "mcp__conveno"],
      deny: ["Read(.env)"],
    });
  });

  it("adds only the rule when the hooks are there already", async () => {
    await apply(await claudeAdapter.plan(env()));
    const j = await readJson(settingsPath());
    delete j.permissions;
    await put(settingsPath(), JSON.stringify(j));
    const changes = await claudeAdapter.plan(env());
    expect(changes).toHaveLength(1);
    expect(changes[0]?.parts).toEqual([{ name: "permissions", kind: "add" }]);
    expect(changes[0]?.description).toContain("mcp__conveno");
    expect(changes[0]?.description).not.toMatch(/hooks to Claude Code/);
  });

  it("refuses a permissions block of the wrong shape", async () => {
    await put(settingsPath(), '{"permissions": []}');
    await expect(claudeAdapter.plan(env())).rejects.toThrow(/"permissions"/);
    await put(settingsPath(), '{"permissions": {"allow": "x"}}');
    await expect(claudeAdapter.plan(env())).rejects.toThrow(/permissions\.allow/);
  });

  it("is empty once installed", async () => {
    await apply(await claudeAdapter.plan(env()));
    expect(await claudeAdapter.plan(env())).toEqual([]);
  });

  it("repairs a missing hook only for that event", async () => {
    await apply(await claudeAdapter.plan(env()));
    const j = await readJson(settingsPath());
    delete j.hooks.UserPromptSubmit;
    await put(settingsPath(), JSON.stringify(j));
    const changes = await claudeAdapter.plan(env());
    expect(changes).toHaveLength(1);
    expect(changes[0]?.description).toMatch(/UserPromptSubmit/);
    expect(changes[0]?.description).not.toMatch(/SessionStart/);
  });

  it("replaces a stale conveno command instead of duplicating it", async () => {
    await apply(await claudeAdapter.plan(env({ conveno: { command: ["/old/conveno"] } })));
    const changes = await claudeAdapter.plan(env({ conveno: { command: ["/new/conveno"] } }));
    await apply(changes);
    const j = await readJson(settingsPath());
    expect(j.hooks.SessionStart).toHaveLength(2);
    expect(j.hooks.SessionStart[0].hooks[0]).toMatchObject({
      command: "/new/conveno",
      args: ["hook", "claude", "SessionStart"],
    });
    expect(j.hooks.SessionStart[1].hooks[0]).toMatchObject({
      command: "/new/conveno",
      args: ["hook", "claude", "Listen"],
    });
    expect(j.hooks.Stop).toHaveLength(2);
    const m = await readJson(mcpPath());
    expect(m.mcpServers.conveno.command).toBe("/new/conveno");
  });

  it("splits node entry points into command and args, paths as they are", async () => {
    const e = env({ conveno: { command: ["C:\\Program Files\\node.exe", "C:\\c\\cli.js"] } });
    const changes = await claudeAdapter.plan(e);
    const st = JSON.parse((changes[1] as ConfigChange).after);
    expect(st.hooks.SessionStart[0].hooks[0]).toMatchObject({
      command: "C:\\Program Files\\node.exe",
      args: ["C:\\c\\cli.js", "hook", "claude", "SessionStart"],
    });
    const srv = JSON.parse((changes[0] as ConfigChange).after).mcpServers.conveno;
    expect(srv.command).toBe("C:\\Program Files\\node.exe");
    expect(srv.args).toEqual(["C:\\c\\cli.js", "mcp", "--cli", "claude"]);
  });

  it("runs node and conveno's script on Windows, never the conveno.cmd shim", async () => {
    // Exec form cannot spawn a .cmd shim on Windows (docs, "Exec form and shell form").
    const bin =
      "C:\\Users\\Dev User\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js";
    const e = env({ platform: "win32", conveno: { command: ["conveno"], bin } });
    const changes = await claudeAdapter.plan(e);
    const settings = changes[1] as ConfigChange;
    const hooks = JSON.parse(settings.after).hooks;
    expect(hooks.UserPromptSubmit[0].hooks[0]).toMatchObject({
      command: "node",
      args: [bin, "hook", "claude", "UserPromptSubmit"],
    });
    expect(hooks.Stop[1].hooks[0]).toMatchObject({
      command: "node",
      args: [bin, "hook", "claude", "Listen"],
    });
    // Installing again finds the same handlers and plans nothing.
    await put(settingsPath(), settings.after);
    await put(mcpPath(), (changes[0] as ConfigChange).after);
    expect(await claudeAdapter.plan(e)).toEqual([]);
  });

  it("replaces shell-form hooks from older versions instead of adding a second set", async () => {
    await put(
      settingsPath(),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [{ type: "command", command: "conveno hook claude SessionStart", timeout: 5 }],
            },
            {
              hooks: [
                { type: "command", command: "conveno hook claude Listen", asyncRewake: true },
              ],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
        },
      }),
    );
    await apply(await claudeAdapter.plan(env()));
    const j = await readJson(settingsPath());
    expect(j.hooks.SessionStart).toHaveLength(2);
    expect(
      j.hooks.SessionStart.every((g: { hooks: { args?: unknown }[] }) => g.hooks[0]?.args),
    ).toBe(true);
    expect(j.hooks.Stop[0]).toEqual({ hooks: [{ type: "command", command: "notify" }] });
    await apply(await claudeAdapter.uninstallPlan(env()));
    expect((await readJson(settingsPath())).hooks).toEqual({
      Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
    });
  });

  it("refuses malformed JSON with a clear error and leaves the file alone", async () => {
    await put(settingsPath(), '{ "hooks": { oops }');
    await expect(claudeAdapter.plan(env())).rejects.toThrow(
      /settings\.json is not valid JSON.*Nothing was changed/s,
    );
    expect(await readFile(settingsPath(), "utf8")).toBe('{ "hooks": { oops }');
    await put(mcpPath(), "[]");
    await expect(claudeAdapter.plan(env())).rejects.toThrow(/must contain a JSON object/);
  });

  it("refuses wrongly shaped hooks or mcpServers", async () => {
    await put(settingsPath(), '{"hooks": []}');
    await expect(claudeAdapter.plan(env())).rejects.toThrow(/"hooks".*must be an object/);
    await put(settingsPath(), "{}");
    await put(mcpPath(), '{"mcpServers": 1}');
    await expect(claudeAdapter.plan(env())).rejects.toThrow(/"mcpServers".*must be an object/);
  });
});

describe("byte-exact edits", () => {
  const original =
    '{\r\n  "a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y",\r\n  "mcpServers": {"other": {"command": "x"}}\r\n}\r\n';

  it("keeps duplicate keys, escapes and line endings outside our key", async () => {
    await put(mcpPath(), original);
    const [c] = await claudeAdapter.plan(env());
    const after = c?.after ?? "";
    expect(after).toContain('"a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y"');
    expect(after).not.toMatch(/[^\r]\n/);
    expect(JSON.parse(after).mcpServers.conveno.command).toBe("conveno");
    // Removing our key again gives back every other byte.
    await writeFile(mcpPath(), after);
    const [u] = await claudeAdapter.uninstallPlan(env());
    expect(JSON.parse(u?.after ?? "").mcpServers).toEqual({ other: { command: "x" } });
    expect(u?.after).toContain('"a": 1,\r\n  "a": 2,\r\n  "path": "C:\\\\x\\u00e9\\/y"');
  });
});

describe("uninstallPlan", () => {
  it("is empty when nothing is installed", async () => {
    expect(await claudeAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("removes only what we added", async () => {
    await put(
      mcpPath(),
      JSON.stringify({ mcpServers: { other: { command: "x" } }, keep: true }, null, 2),
    );
    await put(
      settingsPath(),
      JSON.stringify(
        {
          theme: "dark",
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }],
            Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
          },
        },
        null,
        2,
      ),
    );
    await apply(await claudeAdapter.plan(env()));
    const un = await claudeAdapter.uninstallPlan(env());
    expect(un.find((c) => c.path === mcpPath())?.viaCommand).toEqual([
      "claude",
      "mcp",
      "remove",
      "--scope",
      "user",
      "conveno",
    ]);
    await apply(un);
    const m = await readJson(mcpPath());
    expect(m).toEqual({ mcpServers: { other: { command: "x" } }, keep: true });
    const s = await readJson(settingsPath());
    expect(s).toEqual({
      theme: "dark",
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }],
        Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
      },
    });
    expect(await claudeAdapter.uninstallPlan(env())).toEqual([]);
  });

  it("drops an empty hooks key after install-only then uninstall", async () => {
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env()));
    expect(await readJson(settingsPath())).toEqual({});
    // Ours was the only server and `mcpServers` was not there before: it goes too.
    expect(await readJson(mcpPath())).toEqual({});
  });

  it("uninstall takes out exactly the rule it added and keeps the user's", async () => {
    const before = JSON.stringify({ permissions: { allow: ["Bash(ls)"] } }, null, 2);
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    expect((await readJson(settingsPath())).permissions.allow).toEqual([
      "Bash(ls)",
      "mcp__conveno",
    ]);
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect((await readJson(settingsPath())).permissions).toEqual({ allow: ["Bash(ls)"] });
  });

  it("uninstall keeps an allow list that was there before, empty", async () => {
    const before = JSON.stringify({ permissions: { allow: [] } }, null, 2);
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect((await readJson(settingsPath())).permissions).toEqual({ allow: [] });
  });

  it("uninstall leaves a rule the user had before the install", async () => {
    const before = JSON.stringify({ permissions: { allow: ["mcp__conveno"] } }, null, 2);
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect((await readJson(settingsPath())).permissions).toEqual({ allow: ["mcp__conveno"] });
  });

  it("keeps an empty mcpServers that the baseline says was there before", async () => {
    const before = '{\n  "mcpServers": {}\n}\n';
    await writeFile(mcpPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[mcpPath(), before]])));
    expect(await readJson(mcpPath())).toEqual({ mcpServers: {} });
  });
});

describe("hook", () => {
  // These tests may run inside Claude Code itself, which sets this for every process it starts.
  beforeEach(() => {
    vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Input examples copied from https://code.claude.com/docs/en/hooks
  const sessionStartInput = {
    session_id: "abc123",
    transcript_path: "/Users/.../.claude/projects/.../00893aaf-19fa-41d2-8238-13269b9b3ca0.jsonl",
    cwd: "/Users/...",
    hook_event_name: "SessionStart",
    source: "resume",
    model: "claude-opus-5",
  };
  const promptInput = {
    session_id: "abc123",
    transcript_path: "/Users/.../.claude/projects/.../00893aaf-19fa-41d2-8238-13269b9b3ca0.jsonl",
    cwd: "/Users/...",
    permission_mode: "default",
    hook_event_name: "UserPromptSubmit",
    prompt: "Write a function to calculate the factorial of a number",
  };

  // `session.bind` answers like the `session.byHost` the test sets, unless it sets its own.
  const clientWith = (over: Record<string, unknown>) => {
    const base: Record<string, unknown> = {
      "session.byHost": vi.fn(async () => ({ session: null })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      "turn.start": vi.fn(async () => ({})),
      ...over,
    };
    const byHost = base["session.byHost"] as () => Promise<unknown>;
    return {
      "session.bind": vi.fn(async () => byHost()),
      ...base,
    } as unknown as ConvenoClient;
  };

  it("emits additionalContext for the event when messages exist", async () => {
    const me = sess("claude@web");
    const messages = [textMessage("ship it"), textMessage("also this", { urgent: true })];
    const client = clientWith({
      "session.byHost": vi.fn(async () => ({ session: me })),
      "message.deliver": vi.fn(async () => ({ messages, remaining: 0 })),
    });
    for (const [event, input] of [
      ["SessionStart", sessionStartInput],
      ["UserPromptSubmit", promptInput],
    ] as const) {
      const out = await claudeAdapter.hook(event, input, { client, hostPid: 4242 });
      expect(out.exitCode).toBe(0);
      expect(JSON.parse(out.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: event,
          additionalContext: formatHookContext(messages),
        },
      });
    }
    // Claude Code's own session id from the input (CLAUDE_CODE_SESSION_ID is unset here). Both a
    // session start and a prompt may move the window to it.
    expect(client["session.bind"]).toHaveBeenCalledWith({
      cli: "claude",
      nativeId: "abc123",
      hostPid: 4242,
      turnStart: true,
    });
    expect(client["message.deliver"]).toHaveBeenCalledWith({
      sessionId: me.id,
      maxChars: OUTPUT_MAX_CHARS,
    });
  });

  it("prints nothing without a session, without messages, or on unknown events", async () => {
    const none = await claudeAdapter.hook("UserPromptSubmit", promptInput, {
      client: clientWith({}),
      hostPid: 1,
    });
    expect(none).toEqual({ stdout: "", exitCode: 0 });

    const me = sess("claude@web");
    const empty = await claudeAdapter.hook("SessionStart", sessionStartInput, {
      client: clientWith({ "session.byHost": async () => ({ session: me }) }),
      hostPid: 1,
    });
    expect(empty).toEqual({ stdout: "", exitCode: 0 });

    const unknown = await claudeAdapter.hook(
      "PreToolUse",
      {},
      {
        client: clientWith({ "session.byHost": async () => ({ session: me }) }),
        hostPid: 1,
      },
    );
    expect(unknown).toEqual({ stdout: "", exitCode: 0 });
  });

  const stopInput = {
    session_id: "abc123",
    transcript_path: "~/.claude/projects/.../00893aaf-19fa-41d2-8238-13269b9b3ca0.jsonl",
    cwd: "/Users/...",
    permission_mode: "default",
    hook_event_name: "Stop",
    stop_hook_active: false,
    last_assistant_message: "I've completed the refactoring.",
  };
  const turn = (messages: Message[]) => ({
    messages,
    remaining: 0,
    orchestrator: null,
  });

  it("Stop continues the turn with the framed messages as feedback, not a hook error", async () => {
    const me = sess("claude@web");
    const end = vi.fn(async () => turn([textMessage("next task")]));
    const client = clientWith({ "session.byHost": async () => ({ session: me }), "turn.end": end });
    const out = await claudeAdapter.hook("Stop", stopInput, { client, hostPid: 1 });
    const printed = JSON.parse(out.stdout);
    // docs, "Stop decision control": additionalContext keeps the conversation going.
    expect(printed.decision).toBeUndefined();
    expect(printed.hookSpecificOutput.hookEventName).toBe("Stop");
    expect(printed.hookSpecificOutput.additionalContext).toContain("next task");
    expect(printed.hookSpecificOutput.additionalContext).toContain("Conveno started this turn");
    expect(end).toHaveBeenCalledWith({
      sessionId: me.id,
      allowContinue: true,
      maxChars: OUTPUT_MAX_CHARS,
      // The last assistant message goes with the end of the turn, as the result of a task.
      outcome: "completed",
      finalText: "I've completed the refactoring.",
    });
  });

  it("Stop never blocks while stop_hook_active is set, and lets the turn end quietly", async () => {
    const me = sess("claude@web");
    const end = vi.fn(async () => turn([]));
    const client = clientWith({ "session.byHost": async () => ({ session: me }), "turn.end": end });
    const out = await claudeAdapter.hook(
      "Stop",
      { ...stopInput, stop_hook_active: true },
      { client, hostPid: 1 },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).toHaveBeenCalledWith({
      sessionId: me.id,
      allowContinue: false,
      maxChars: OUTPUT_MAX_CHARS,
      outcome: "completed",
      finalText: "I've completed the refactoring.",
    });
  });

  it("Interrupt ends the turn as interrupted, with what was written, and never continues", async () => {
    const me = sess("claude@web");
    const end = vi.fn(async () => turn([]));
    const client = clientWith({ "session.byHost": async () => ({ session: me }), "turn.end": end });
    const out = await claudeAdapter.hook(
      "Interrupt",
      { ...stopInput, hook_event_name: "Interrupt", source: "user", reason: "stop" },
      { client, hostPid: 1 },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).toHaveBeenCalledWith({
      sessionId: me.id,
      allowContinue: false,
      maxChars: OUTPUT_MAX_CHARS,
      outcome: "interrupted",
      finalText: "I've completed the refactoring.",
    });
  });

  it("StopFailure ends the turn as failed with the error text, and never continues", async () => {
    const me = sess("claude@web");
    const run = async (input: object) => {
      const end = vi.fn(async () => turn([]));
      const client = clientWith({
        "session.byHost": async () => ({ session: me }),
        "turn.end": end,
      });
      const out = await claudeAdapter.hook(
        "StopFailure",
        { ...stopInput, hook_event_name: "StopFailure", ...input },
        { client, hostPid: 1 },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      return end;
    };
    expect(
      await run({ error: "rate_limit", last_assistant_message: "API Error: Rate limit reached" }),
    ).toHaveBeenCalledWith({
      sessionId: me.id,
      allowContinue: false,
      maxChars: OUTPUT_MAX_CHARS,
      outcome: "failed",
      finalText: "API Error: Rate limit reached",
    });
    // Without the shown text: the raw details, then the short code.
    expect(
      await run({
        error: "server_error",
        error_details: "overloaded",
        last_assistant_message: undefined,
      }),
    ).toHaveBeenCalledWith(expect.objectContaining({ outcome: "failed", finalText: "overloaded" }));
    expect(await run({ error: "unknown", last_assistant_message: undefined })).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "failed", finalText: "unknown" }),
    );
    expect(
      await run({ error: "max_output_tokens", last_assistant_message: "cut" }),
    ).toHaveBeenCalledWith(expect.objectContaining({ outcome: "max_tokens" }));
  });

  it("installs the StopFailure hook with the listener", () => {
    expect(HOOK_EVENTS).toContain("StopFailure");
  });

  it("Listen exits 2 with the framed messages on stderr when work arrives", async () => {
    const me = sess("claude@web");
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "events.subscribe": async () => ({ subscribed: [] }),
      "turn.wake": async () => ({ ...turn([textMessage("wake up")]), superseded: false }),
      onEvent: () => () => undefined,
    });
    const out = await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
    expect(out.exitCode).toBe(2);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain("wake up");
    // Claude Code puts "Stop hook blocking error" in front: the first line says it is not one.
    expect(out.stderr?.startsWith(`${WAKE_LEAD}\n\n[conveno] 1 message arrived`)).toBe(true);
    expect(claudeAdapter.listenEvents).toEqual(["Listen"]);
  });

  it("keeps everything it prints under Claude Code's 10,000-character hook cap", async () => {
    // Claude Code saves longer hook output to a file and shows Claude only a 2,000-character preview.
    expect(OUTPUT_MAX_CHARS).toBeLessThan(10_000);
    const me = sess("claude@web");
    const wake = vi.fn(async (p: { maxChars?: number }) => {
      // What a budget-aware daemon hands back: framed, it fits in maxChars.
      const ms = [textMessage("x".repeat((p.maxChars ?? 0) - 1_000))];
      return { ...turn(ms), superseded: false };
    });
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "events.subscribe": async () => ({ subscribed: [] }),
      "turn.wake": wake,
      onEvent: () => () => undefined,
    });
    const out = await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
    const asked = wake.mock.calls[0]?.[0].maxChars ?? Infinity;
    expect(asked + WAKE_LEAD.length + 2).toBeLessThanOrEqual(OUTPUT_MAX_CHARS);
    expect(out.stderr?.length ?? 0).toBeLessThanOrEqual(OUTPUT_MAX_CHARS);
  });

  it("Listen waits for its session to register before it listens", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const me = sess("claude@web");
      let lookups = 0;
      const client = clientWith({
        // The MCP server registers the session on the third look.
        "session.byHost": async () => ({ session: ++lookups >= 3 ? me : null }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": async () => ({ ...turn([textMessage("first task")]), superseded: false }),
        onEvent: () => () => undefined,
      });
      const pending = claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
      await vi.advanceTimersByTimeAsync(2_000);
      const out = await pending;
      // Found on the third look; the wait for work looks once more before it asks for a batch.
      expect(lookups).toBe(4);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain("first task");
    } finally {
      vi.useRealTimers();
    }
  });

  it("Listen puts the batch back when Claude Code exited while it was handed over", async () => {
    const me = sess("claude@web");
    let alive = true;
    const msg = textMessage("too late");
    const requeue = vi.fn(async (p: { ids: string[] }) => ({ requeued: p.ids.length }));
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "events.subscribe": async () => ({ subscribed: [] }),
      "turn.wake": async () => {
        alive = false;
        return { ...turn([msg]), superseded: false };
      },
      "message.requeue": requeue,
      onEvent: () => () => undefined,
    });
    const out = await claudeAdapter.hook(
      "Listen",
      {},
      { client, hostPid: 1, isAlive: () => alive },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(requeue).toHaveBeenCalledWith({ sessionId: me.id, ids: [msg.id] });
  });

  it("arms the listener with a timeout below the largest timer delay", () => {
    expect(LISTEN_TIMEOUT_SECONDS * 1000).toBeLessThan(2 ** 31 - 1);
    expect(LISTEN_MAX_MS).toBeLessThan(LISTEN_TIMEOUT_SECONDS * 1000);
  });

  it.each(["sdk-cli", "sdk-ts", "sdk-py"])(
    "Listen returns at once in a non-interactive run (%s), which would wait for it",
    async (entry) => {
      vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", entry);
      const byHost = vi.fn(async () => ({ session: sess("claude@web") }));
      const client = clientWith({ "session.byHost": byHost });
      expect(await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 })).toEqual({
        stdout: "",
        exitCode: 0,
      });
      expect(byHost).not.toHaveBeenCalled();
    },
  );

  it("Listen keeps listening across a daemon restart and wakes Claude afterwards", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
    try {
      const me = sess("claude@web");
      let up = true;
      const down = () => {
        throw new Error("Connection to the Conveno daemon closed.");
      };
      let wakes = 0;
      const client = clientWith({
        "session.byHost": async () => (up ? { session: me } : down()),
        "events.subscribe": async () => (up ? { subscribed: [] } : down()),
        "turn.wake": async () => {
          if (!up) return down();
          // The daemon stops during the first wait; after the restart work is waiting.
          if (++wakes === 1) {
            up = false;
            return down();
          }
          return { ...turn([textMessage("after restart")]), superseded: false };
        },
        onEvent: () => () => undefined,
      });
      const pending = claudeAdapter.hook("Listen", {}, { client, hostPid: 1, isAlive: () => true });
      await vi.advanceTimersByTimeAsync(5_000);
      up = true;
      await vi.advanceTimersByTimeAsync(10_000);
      const out = await pending;
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain("after restart");
    } finally {
      vi.useRealTimers();
    }
  });

  it("PostToolUse adds waiting messages next to the tool result", async () => {
    const me = sess("claude@web");
    const messages = [textMessage("mid-turn note")];
    const deliver = vi.fn(async () => ({ messages, remaining: 0 }));
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "message.deliver": deliver,
    });
    const input = {
      session_id: "abc123",
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_input: { file_path: "/path/to/file.txt", content: "file content" },
      tool_response: { filePath: "/path/to/file.txt", type: "create" },
      tool_use_id: "toolu_01ABC123",
    };
    const out = await claudeAdapter.hook("PostToolUse", input, { client, hostPid: 1 });
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: formatHookContext(messages),
      },
    });
    // Inside a subagent the main conversation would never see them: take nothing.
    deliver.mockClear();
    const sub = await claudeAdapter.hook(
      "PostToolUse",
      { ...input, agent_id: "agent-1", agent_type: "Explore" },
      { client, hostPid: 1 },
    );
    expect(sub).toEqual({ stdout: "", exitCode: 0 });
    expect(deliver).not.toHaveBeenCalled();
  });

  it("finds the session by CLAUDE_CODE_SESSION_ID", async () => {
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "c1d2");
    const me = { ...sess("claude@web"), cli: "claude" };
    const bind = vi.fn(async (p: { nativeId: string }) => ({
      session: p.nativeId === "c1d2" ? me : null,
    }));
    const client = clientWith({ "session.bind": bind });
    await claudeAdapter.hook("UserPromptSubmit", promptInput, { client, hostPid: 4242 });
    expect(bind).toHaveBeenLastCalledWith({
      cli: "claude",
      nativeId: "c1d2",
      hostPid: 4242,
      turnStart: true,
    });
    expect(client["message.deliver"]).toHaveBeenCalledWith({
      sessionId: me.id,
      maxChars: OUTPUT_MAX_CHARS,
    });
  });

  it("only a session start or a prompt may move the window to a conversation", async () => {
    const me = { ...sess("claude@web"), cli: "claude" };
    const bind = vi.fn(async () => ({ session: me }));
    const client = clientWith({ "session.bind": bind, "turn.end": async () => turn([]) });
    const ctx = { client, hostPid: 4242 };
    const flag = () => (bind.mock.calls.at(-1) as unknown as [{ turnStart: boolean }])[0].turnStart;
    await claudeAdapter.hook("SessionStart", sessionStartInput, ctx);
    expect(flag()).toBe(true);
    await claudeAdapter.hook("UserPromptSubmit", promptInput, ctx);
    expect(flag()).toBe(true);
    await claudeAdapter.hook(
      "PostToolUse",
      { ...promptInput, hook_event_name: "PostToolUse" },
      ctx,
    );
    expect(flag()).toBe(false);
    await claudeAdapter.hook("Stop", stopInput, ctx);
    expect(flag()).toBe(false);
    await claudeAdapter.hook("SessionEnd", { ...promptInput, hook_event_name: "SessionEnd" }, ctx);
    expect(flag()).toBe(false);
  });

  it("a hook of a conversation the window left changes nothing", async () => {
    // The daemon answers no session for the old conversation's Stop.
    const end = vi.fn(async () => turn([textMessage("must not be taken")]));
    const client = clientWith({
      "session.bind": async () => ({ session: null }),
      "turn.end": end,
    });
    const out = await claudeAdapter.hook("Stop", stopInput, { client, hostPid: 4242 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).not.toHaveBeenCalled();
  });

  it("SessionEnd ends the turn without delivering anything", async () => {
    const me = { ...sess("claude@web"), cli: "claude" };
    const end = vi.fn(async () => turn([]));
    const client = clientWith({ "session.bind": async () => ({ session: me }), "turn.end": end });
    const out = await claudeAdapter.hook(
      "SessionEnd",
      { session_id: "abc123", hook_event_name: "SessionEnd", reason: "clear" },
      { client, hostPid: 4242 },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).toHaveBeenCalledWith({ sessionId: me.id, allowContinue: false });
    expect(client["message.deliver"]).not.toHaveBeenCalled();
  });

  describe("a prompt before the session registered", () => {
    let dataHome: string;
    beforeEach(async () => {
      dataHome = await mkdtemp(join(tmpdir(), "conveno-claude-pending-"));
      vi.stubEnv("XDG_DATA_HOME", dataHome);
      vi.stubEnv("HOME", dataHome);
      vi.stubEnv("LOCALAPPDATA", dataHome);
    });
    afterEach(async () => {
      await rm(dataHome, { recursive: true, force: true });
    });
    const notes = () =>
      pendingTurn(dataDir(process.platform, process.env), CLAUDE_PENDING_TURN_FOLDER);

    it("leaves a note for the MCP server when no session owns the prompt", async () => {
      await claudeAdapter.hook("UserPromptSubmit", promptInput, {
        client: clientWith({}),
        hostPid: 1,
      });
      expect(await notes().take("abc123")).toBe(true);
    });

    it("leaves a note when no Claude Code session is online at all", async () => {
      await claudeAdapter.hookWithoutSession?.("UserPromptSubmit", promptInput);
      expect(await notes().take("abc123")).toBe(true);
      await claudeAdapter.hookWithoutSession?.("Stop", { ...promptInput, hook_event_name: "Stop" });
      expect(await notes().take("abc123")).toBe(false);
    });

    it("leaves no note when a session owns the prompt", async () => {
      const me = sess("claude@web");
      await claudeAdapter.hook("UserPromptSubmit", promptInput, {
        client: clientWith({ "session.byHost": async () => ({ session: me }) }),
        hostPid: 1,
      });
      expect(await notes().take("abc123")).toBe(false);
    });

    it("drops the note when the turn ends first", async () => {
      await notes().mark("abc123");
      await claudeAdapter.hook(
        "Stop",
        { ...promptInput, hook_event_name: "Stop" },
        {
          client: clientWith({}),
          hostPid: 1,
        },
      );
      expect(await notes().take("abc123")).toBe(false);
    });
  });

  describe("the listener armed at startup (wakeBeforeFirstPrompt)", () => {
    let dataHome: string;
    const startup = {
      session_id: "abc123",
      hook_event_name: "SessionStart",
      source: "startup",
    };
    beforeEach(async () => {
      dataHome = await mkdtemp(join(tmpdir(), "conveno-claude-data-"));
      // Every platform's data dir lands in the temp folder: XDG on Linux, HOME on macOS,
      // LOCALAPPDATA on Windows.
      vi.stubEnv("XDG_DATA_HOME", dataHome);
      vi.stubEnv("HOME", dataHome);
      vi.stubEnv("LOCALAPPDATA", dataHome);
    });
    afterEach(async () => {
      await rm(dataHome, { recursive: true, force: true });
    });
    const listening = () => {
      const me = { ...sess("claude@web"), cli: "claude", spawned: false };
      const wake = vi.fn(async () => ({ ...turn([]), superseded: true }));
      const client = clientWith({
        "session.bind": async () => ({ session: me }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": wake,
        onEvent: () => () => undefined,
      });
      return { client, wake, me };
    };

    it("listens on a fresh start by default", async () => {
      const { client, wake } = listening();
      await claudeAdapter.hook("Listen", startup, { client, hostPid: 4242 });
      expect(wake).toHaveBeenCalled();
    });

    it("does not listen on a fresh start when the setting is off", async () => {
      await put(
        dataPaths(process.platform, dataDir(process.platform, process.env)).settings,
        '{"wakeBeforeFirstPrompt":false}',
      );
      const { client, wake } = listening();
      const out = await claudeAdapter.hook("Listen", startup, { client, hostPid: 4242 });
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(wake).not.toHaveBeenCalled();
    });

    it("listens on a fresh start for a session the lead started", async () => {
      await put(
        dataPaths(process.platform, dataDir(process.platform, process.env)).settings,
        '{"wakeBeforeFirstPrompt":false}',
      );
      const { client, wake, me } = listening();
      me.spawned = true;
      await claudeAdapter.hook("Listen", startup, { client, hostPid: 4242 });
      expect(wake).toHaveBeenCalled();
    });

    it("listens after resume, clear, compact and fork, and after a Stop", async () => {
      for (const source of ["resume", "clear", "compact", "fork"]) {
        const { client, wake } = listening();
        await claudeAdapter.hook("Listen", { ...startup, source }, { client, hostPid: 4242 });
        expect(wake).toHaveBeenCalled();
      }
      const { client, wake } = listening();
      await claudeAdapter.hook("Listen", stopInput, { client, hostPid: 4242 });
      expect(wake).toHaveBeenCalled();
    });

    it("a listener armed by a session start may move the window; one armed by a Stop may not", async () => {
      const calls: boolean[] = [];
      const me = { ...sess("claude@web"), cli: "claude", spawned: false };
      const client = clientWith({
        "session.bind": async (p: { turnStart: boolean }) => {
          calls.push(p.turnStart);
          return { session: me };
        },
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": async () => ({ ...turn([]), superseded: true }),
        onEvent: () => () => undefined,
      });
      await claudeAdapter.hook(
        "Listen",
        { ...startup, source: "resume" },
        { client, hostPid: 4242 },
      );
      await claudeAdapter.hook("Listen", stopInput, { client, hostPid: 4242 });
      expect(calls[0]).toBe(true);
      expect(calls.at(-1)).toBe(false);
    });
  });

  it("Listen exits 0 silently when it is replaced", async () => {
    const me = sess("claude@web");
    const client = clientWith({
      "session.byHost": async () => ({ session: me }),
      "events.subscribe": async () => ({ subscribed: [] }),
      "turn.wake": async () => ({ ...turn([]), superseded: true }),
      onEvent: () => () => undefined,
    });
    expect(await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 })).toEqual({
      stdout: "",
      exitCode: 0,
    });
  });

  it("swallows client errors", async () => {
    const client = clientWith({
      "session.byHost": async () => {
        throw new Error("daemon down");
      },
    });
    const err = vi.spyOn(process.stderr, "write");
    const out = await claudeAdapter.hook("UserPromptSubmit", promptInput, { client, hostPid: 1 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  describe("Claude Code's inbox", () => {
    let dataHome: string;
    const socket = "/tmp/cc-socks-test/4242.sock";
    /** A pid no process has: above Linux's pid_max and macOS's, and not a Windows pid in use. */
    const DEAD_PID = 999_999_999;
    const note = () => claudeInboxNote(dataDir(process.platform, process.env));
    beforeEach(async () => {
      dataHome = await mkdtemp(join(tmpdir(), "conveno-claude-inbox-"));
      vi.stubEnv("XDG_DATA_HOME", dataHome);
      vi.stubEnv("HOME", dataHome);
      vi.stubEnv("LOCALAPPDATA", dataHome);
      vi.stubEnv("CLAUDE_CODE_MESSAGING_SOCKET", socket);
      vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
      vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
    });
    afterEach(async () => {
      await rm(dataHome, { recursive: true, force: true });
    });

    it("Listen arms the inbox and stands by while the MCP server wakes the session", async () => {
      expect(note().claim(socket, process.pid)).toBe(true);
      const wake = vi.fn(async () => ({ ...turn([]), superseded: true }));
      const client = clientWith({
        "session.byHost": async () => ({ session: sess("claude@web") }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": wake,
        onEvent: () => () => undefined,
      });
      let done = false;
      const out = claudeAdapter.hook("Listen", {}, { client, hostPid: 1 }).then((o) => {
        done = true;
        return o;
      });
      await vi.waitFor(() => expect(note().armed(socket)).toBe(true));
      await new Promise((r) => setTimeout(r, 1_500));
      expect(done).toBe(false);
      expect(wake).not.toHaveBeenCalled();
      // The MCP server gives the inbox up (Claude Code held its post): the listener wakes it itself.
      note().release(socket, process.pid);
      expect(await out).toEqual({ stdout: "", exitCode: 0 });
      expect(wake).toHaveBeenCalled();
    }, 15_000);

    it("a Listen that a newer Listen replaced stops standing by", async () => {
      expect(note().claim(socket, process.pid)).toBe(true);
      const client = clientWith({
        "session.byHost": async () => ({ session: sess("claude@web") }),
        "turn.wake": vi.fn(),
      });
      const out = claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
      await vi.waitFor(() => expect(note().armed(socket)).toBe(true));
      note().arm(socket, "newer-listener");
      expect(await out).toEqual({ stdout: "", exitCode: 0 });
    }, 15_000);

    it("Listen listens itself when the note's process is gone", async () => {
      expect(note().claim(socket, DEAD_PID)).toBe(true);
      const wake = vi.fn(async () => ({ ...turn([]), superseded: true }));
      const client = clientWith({
        "session.byHost": async () => ({ session: sess("claude@web") }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": wake,
        onEvent: () => () => undefined,
      });
      await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
      expect(wake).toHaveBeenCalled();
      expect(note().armed(socket)).toBe(false);
    });

    it("Listen listens itself without an inbox socket", async () => {
      vi.stubEnv("CLAUDE_CODE_MESSAGING_SOCKET", "");
      const wake = vi.fn(async () => ({ ...turn([]), superseded: true }));
      const client = clientWith({
        "session.byHost": async () => ({ session: sess("claude@web") }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": wake,
        onEvent: () => () => undefined,
      });
      await claudeAdapter.hook("Listen", {}, { client, hostPid: 1 });
      expect(wake).toHaveBeenCalled();
    });

    it("Listen sees Claude Code exit through the registered session's host, not a failed early walk", async () => {
      // The first window after a restart: the hook's own walk ran before the session registered,
      // found nothing, and keeps that answer. The session the MCP server registered knows the host.
      const me = { ...sess("claude@web"), hostPid: 777 };
      let alive = true;
      const requeue = vi.fn(async (p: { ids: string[] }) => ({ requeued: p.ids.length }));
      const client = clientWith({
        "session.bind": async () => ({ session: me }),
        "events.subscribe": async () => ({ subscribed: [] }),
        "turn.wake": async () => {
          alive = false;
          return { ...turn([textMessage("too late")]), superseded: false };
        },
        "message.requeue": requeue,
        onEvent: () => () => undefined,
      });
      const out = await claudeAdapter.hook(
        "Listen",
        { session_id: "abc123", hook_event_name: "Stop" },
        {
          client,
          ppid: 777,
          resolveHostPid: async () => undefined,
          isAlive: (pid) => pid === 777 && alive,
        },
      );
      expect(out).toEqual({ stdout: "", exitCode: 0 });
      expect(requeue).toHaveBeenCalledTimes(1);
    });

    it("UserPromptSubmit tells the MCP server a turn started", async () => {
      note().claim(socket, process.pid);
      const before = Date.now();
      await claudeAdapter.hook("UserPromptSubmit", promptInput, {
        client: clientWith({}),
        hostPid: 1,
      });
      expect(note().turnSince(socket, before)).toBe(true);
    });

    it("UserPromptSubmit leaves no turn note without a live MCP server", async () => {
      note().claim(socket, DEAD_PID);
      await claudeAdapter.hook("UserPromptSubmit", promptInput, {
        client: clientWith({}),
        hostPid: 1,
      });
      expect(note().turnSince(socket, 0)).toBe(false);
    });
  });
});

describe("conveno doctor", () => {
  const detection = (version: string) => ({ installed: true, version, configPaths: [] });
  const withVersion = (version: string, over: Partial<AdapterEnv> = {}) =>
    env({ exec: async () => ({ code: 0, stdout: `${version} (Claude Code)\n` }), ...over });

  it("says idle sessions are woken through the inbox on a new enough Claude Code", async () => {
    expect(await claudeAdapter.wakeNote?.(withVersion("2.1.337"), detection("2.1.337"))).toBe(
      "wakes idle sessions through its inbox",
    );
  });

  it("says an older Claude Code is woken with a hook", async () => {
    expect(await claudeAdapter.wakeNote?.(withVersion("2.1.300"), detection("2.1.300"))).toBe(
      "wakes idle sessions with a hook (2.1.331 or newer uses its inbox)",
    );
  });

  it("says a hook wakes sessions, and warns, when user settings hold messages", async () => {
    await put(settingsPath(), JSON.stringify({ crossSessionInbound: "hold" }));
    const e = withVersion("2.1.337");
    expect(await claudeAdapter.wakeNote?.(e, detection("2.1.337"))).toBe(
      "wakes idle sessions with a hook",
    );
    const warnings = (await claudeAdapter.doctorWarnings?.(e)) ?? [];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.what).toContain('crossSessionInbound is "hold"');
    expect(warnings[0]?.what).toContain(settingsPath());
    expect(warnings[0]?.fix).toContain("Remove crossSessionInbound");
  });

  it("warns about refuse and about a value Claude Code does not know", async () => {
    await put(settingsPath(), JSON.stringify({ crossSessionInbound: "refuse" }));
    const [refuse] = (await claudeAdapter.doctorWarnings?.(withVersion("2.1.337"))) ?? [];
    expect(refuse?.what).toContain("drops messages");
    await put(settingsPath(), JSON.stringify({ crossSessionInbound: "maybe" }));
    const [invalid] = (await claudeAdapter.doctorWarnings?.(withVersion("2.1.337"))) ?? [];
    expect(invalid?.what).toContain("does not know");
  });

  it("hints when the shell carries another Claude Code's entrypoint, so the hooks skip", async () => {
    const withEntry = (entry: string, platform: NodeJS.Platform = "linux") =>
      withVersion("2.1.337", { platform, env: { CLAUDE_CODE_ENTRYPOINT: entry } });
    const [w] = (await claudeAdapter.doctorWarnings?.(withEntry("sdk-cli"))) ?? [];
    expect(w?.what).toContain("CLAUDE_CODE_ENTRYPOINT");
    expect(w?.what).toContain("sdk-cli");
    expect(w?.fix).toContain("unset CLAUDE_CODE_ENTRYPOINT");
    const [win] = (await claudeAdapter.doctorWarnings?.(withEntry("sdk-ts", "win32"))) ?? [];
    expect(win?.fix).toContain("Remove-Item Env:CLAUDE_CODE_ENTRYPOINT");
    expect(await claudeAdapter.doctorWarnings?.(withEntry("cli"))).toEqual([]);
  });

  it("does not warn when nothing holds messages, or when the inbox is not used anyway", async () => {
    expect(await claudeAdapter.doctorWarnings?.(withVersion("2.1.337"))).toEqual([]);
    await put(settingsPath(), JSON.stringify({ crossSessionInbound: "accept" }));
    expect(await claudeAdapter.doctorWarnings?.(withVersion("2.1.337"))).toEqual([]);
    await put(settingsPath(), JSON.stringify({ crossSessionInbound: "hold" }));
    expect(await claudeAdapter.doctorWarnings?.(withVersion("2.1.300"))).toEqual([]);
  });
});

describe("change component and kind", () => {
  it("marks a first install as an addition of both parts", async () => {
    const changes = await claudeAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "add"],
      ["hooks", "add"],
    ]);
  });
  it("marks a moved conveno command as an update of both parts", async () => {
    await apply(await claudeAdapter.plan(env()));
    const changes = await claudeAdapter.plan(env({ conveno: { command: ["/new/conveno"] } }));
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "update"],
      ["hooks", "update"],
    ]);
  });
  it("marks one missing hook event of an installed pair as an update", async () => {
    await apply(await claudeAdapter.plan(env()));
    const settings = await readJson(settingsPath());
    delete settings.hooks.UserPromptSubmit;
    await put(settingsPath(), JSON.stringify(settings));
    const changes = await claudeAdapter.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["hooks", "update"]]);
  });
  it("marks uninstall changes as removals", async () => {
    await apply(await claudeAdapter.plan(env()));
    const changes = await claudeAdapter.uninstallPlan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
      ["hooks", "remove"],
    ]);
  });
});

describe("hook events for needs you", () => {
  const handler = (event: string, timeout = 5) => ({
    type: "command",
    command: "conveno",
    args: ["hook", "claude", event],
    timeout,
  });

  it("plans the new events, the Notification matcher and the long PermissionRequest timeout", async () => {
    const [, settings] = (await claudeAdapter.plan(env())) as [ConfigChange, ConfigChange];
    const hooks = JSON.parse(settings.after).hooks;
    expect(hooks.PostToolUseFailure).toEqual([{ hooks: [handler("PostToolUseFailure")] }]);
    expect(hooks.PermissionDenied).toEqual([{ hooks: [handler("PermissionDenied")] }]);
    expect(hooks.PermissionRequest).toEqual([
      { hooks: [handler("PermissionRequest", PERMISSION_HOOK_TIMEOUT_SECONDS)] },
    ]);
    expect(PERMISSION_HOOK_TIMEOUT_SECONDS).toBe(3_600);
    expect(hooks.Notification).toEqual([
      { matcher: NOTIFICATION_MATCHER, hooks: [handler("Notification")] },
    ]);
    expect(NOTIFICATION_MATCHER).toBe("permission_prompt|elicitation_dialog");
    for (const e of HOOK_EVENTS) expect(hooks[e]).toBeDefined();
    // Only Notification has a matcher.
    for (const e of HOOK_EVENTS) {
      expect(hooks[e].some((g: { matcher?: string }) => "matcher" in g)).toBe(e === "Notification");
    }
  });

  it("is idempotent once applied", async () => {
    await apply(await claudeAdapter.plan(env()));
    expect(await claudeAdapter.plan(env())).toEqual([]);
  });

  it("adds a missing matcher to a Notification hook that was installed without one", async () => {
    await apply(await claudeAdapter.plan(env()));
    const s = await readJson(settingsPath());
    delete s.hooks.Notification[0].matcher;
    await put(settingsPath(), JSON.stringify(s));
    const changes = await claudeAdapter.plan(env());
    expect(changes.map((c) => c.component)).toEqual(["hooks"]);
    await apply(changes);
    expect((await readJson(settingsPath())).hooks.Notification).toEqual([
      { matcher: NOTIFICATION_MATCHER, hooks: [handler("Notification")] },
    ]);
  });

  it("keeps the person's own hook on an event next to ours", async () => {
    const own = { hooks: [{ type: "command", command: "notify" }] };
    await put(settingsPath(), JSON.stringify({ hooks: { Notification: [own] } }));
    await apply(await claudeAdapter.plan(env()));
    expect((await readJson(settingsPath())).hooks.Notification).toEqual([
      own,
      { matcher: NOTIFICATION_MATCHER, hooks: [handler("Notification")] },
    ]);
    await apply(await claudeAdapter.uninstallPlan(env()));
    expect((await readJson(settingsPath())).hooks).toEqual({ Notification: [own] });
  });

  it("uninstall removes every new event", async () => {
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env()));
    expect(await readJson(settingsPath())).toEqual({});
  });

  it("uninstall with a baseline keeps events that were there (empty) before, and the hooks object", async () => {
    const before = JSON.stringify({ hooks: { PermissionRequest: [], Notification: [] } }, null, 2);
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect(await readJson(settingsPath())).toEqual({
      hooks: { PermissionRequest: [], Notification: [] },
    });
  });

  it("uninstall with a baseline keeps an empty hooks object that was there before", async () => {
    const before = '{\n  "hooks": {}\n}\n';
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect(await readJson(settingsPath())).toEqual({ hooks: {} });
  });

  it("uninstall without those in the baseline drops the events", async () => {
    const before = "{}\n";
    await put(settingsPath(), before);
    await apply(await claudeAdapter.plan(env()));
    await apply(await claudeAdapter.uninstallPlan(env(), new Map([[settingsPath(), before]])));
    expect(await readJson(settingsPath())).toEqual({});
  });

  it("waits on PermissionRequest only", () => {
    expect(claudeAdapter.waitEvents).toEqual(["PermissionRequest"]);
  });
});

describe("needs you in hooks", () => {
  let dataRoot: string;
  // Where the adapter keeps markers on this OS (XDG on Linux, Library on macOS, LOCALAPPDATA on
  // Windows), with the variables stubbed below.
  const marker = (id = "abc123") =>
    join(dataDir(process.platform, process.env), "claude-needs", id);
  const markerExists = () => existsSync(marker());

  beforeEach(async () => {
    dataRoot = join(home, "xdg");
    vi.stubEnv("XDG_DATA_HOME", dataRoot);
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("LOCALAPPDATA", dataRoot);
    // These tests may run inside Claude Code itself, which sets these for every process it starts.
    vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
    vi.stubEnv("CLAUDE_CODE_MESSAGING_SOCKET", "");
  });

  const me = { ...sess("claude@web"), cli: "claude" } as ReturnType<typeof sess> & {
    needsYou?: unknown[];
  };
  const base = { session_id: "abc123", cwd: "/w" };
  const bashInput = {
    ...base,
    hook_event_name: "PermissionRequest",
    tool_name: "Bash",
    tool_input: { command: "ls", description: "List" },
    permission_suggestions: [{ type: "addRules", behavior: "allow", rules: [] }],
  };
  const bashId = needIdFor("Bash", bashInput.tool_input);
  const open = (id: string) => ({
    id,
    kind: "permission",
    text: "t",
    since: "2026-12-07T00:00:00Z",
  });

  type Over = Record<string, unknown>;
  function clientWith(over: Over = {}, session: unknown = me) {
    return {
      "session.bind": vi.fn(async () => ({ session })),
      "message.deliver": vi.fn(async () => ({ messages: [], remaining: 0 })),
      "turn.start": vi.fn(async () => ({})),
      "turn.end": vi.fn(async () => ({ messages: [], remaining: 0, orchestrator: null })),
      "needs.set": vi.fn(async () => ({})),
      "needs.clear": vi.fn(async () => ({ cleared: 1 })),
      "needs.wait": vi.fn(async () => ({ outcome: "timeout" })),
      ...over,
    } as unknown as ConvenoClient & {
      "needs.set": ReturnType<typeof vi.fn>;
      "needs.clear": ReturnType<typeof vi.fn>;
      "needs.wait": ReturnType<typeof vi.fn>;
      "session.bind": ReturnType<typeof vi.fn>;
    };
  }
  const run = (event: string, input: unknown, client: ConvenoClient) =>
    claudeAdapter.hook(event, input, { client, hostPid: 1 });
  const EMPTY_OUT = { stdout: "", exitCode: 0 };
  const decisionOut = (decision: unknown) => ({
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision },
    }),
    exitCode: 0,
  });
  const answered = (optionId?: string, text?: string) => ({
    outcome: "answered",
    answer: { ...(optionId ? { optionId } : {}), ...(text ? { text } : {}) },
  });

  describe("PermissionRequest", () => {
    it("shows the need with its expiry, writes the marker and prints an allow on yes", async () => {
      const wait = vi.fn(async () => answered("yes"));
      const client = clientWith({ "needs.wait": wait });
      const before = Date.now();
      const out = await run("PermissionRequest", bashInput, client);
      expect(out).toEqual(decisionOut({ behavior: "allow" }));
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
      const arg = client["needs.set"].mock.calls[0]?.[0];
      expect(arg).toMatchObject({
        sessionId: me.id,
        need: {
          id: bashId,
          kind: "permission",
          text: "List\nls",
          tool: "Bash",
          answerable: "here",
        },
      });
      expect(arg.need.options.map((o: { id: string }) => o.id)).toEqual(["yes", "always", "no"]);
      const expires = Date.parse(arg.need.expiresAt);
      expect(expires).toBeGreaterThan(before + 3_500_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 3_600_000);
      expect(wait).toHaveBeenCalledWith({ sessionId: me.id, id: bashId, timeoutMs: 300_000 });
      expect(markerExists()).toBe(true);
      // Answered: it is not set again or cleared by the hook.
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
      expect(client["needs.clear"]).not.toHaveBeenCalled();
    });

    it("always applies Claude Code's suggestions", async () => {
      const client = clientWith({ "needs.wait": async () => answered("always") });
      const out = await run("PermissionRequest", bashInput, client);
      expect(out).toEqual(
        decisionOut({ behavior: "allow", updatedPermissions: bashInput.permission_suggestions }),
      );
    });

    it("no prints a deny with the message", async () => {
      const client = clientWith({ "needs.wait": async () => answered("no") });
      const out = await run("PermissionRequest", bashInput, client);
      expect(out).toEqual(decisionOut({ behavior: "deny", message: DENIED_HERE }));
    });

    it("an answer that does not fit leaves the window to decide", async () => {
      const wait = vi.fn(async () => answered("bogus"));
      const client = clientWith({ "needs.wait": wait });
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(wait).toHaveBeenCalledTimes(1);
    });

    const ask = {
      ...base,
      hook_event_name: "PermissionRequest",
      tool_name: "AskUserQuestion",
      tool_input: {
        questions: [
          {
            question: "Which db?",
            header: "DB",
            multiSelect: false,
            options: [{ label: "Postgres" }, { label: "SQLite" }],
          },
        ],
      },
    };

    it("a question answered by option prints the label under the question", async () => {
      const client = clientWith({ "needs.wait": async () => answered("o1") });
      const out = await run("PermissionRequest", ask, client);
      expect(out).toEqual(
        decisionOut({
          behavior: "allow",
          updatedInput: { ...ask.tool_input, answers: { "Which db?": "SQLite" } },
        }),
      );
      expect(client["needs.set"].mock.calls[0]?.[0].need).toMatchObject({
        kind: "question",
        allowText: true,
        answerable: "here",
      });
    });

    it("a question answered by typed text prints the text", async () => {
      const client = clientWith({ "needs.wait": async () => answered(undefined, "MySQL") });
      const out = await run("PermissionRequest", ask, client);
      expect(out).toEqual(
        decisionOut({
          behavior: "allow",
          updatedInput: { ...ask.tool_input, answers: { "Which db?": "MySQL" } },
        }),
      );
    });

    it("an in-window question is set and returns at once, without waiting", async () => {
      const multi = {
        ...ask,
        tool_input: { questions: [{ ...ask.tool_input.questions[0], multiSelect: true }] },
      };
      const client = clientWith();
      expect(await run("PermissionRequest", multi, client)).toEqual(EMPTY_OUT);
      const need = client["needs.set"].mock.calls[0]?.[0].need;
      expect(need).toMatchObject({ kind: "question", answerable: "in-window" });
      expect(need.expiresAt).toBeUndefined();
      expect(client["needs.wait"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(true);
    });

    it("cleared prints nothing and does not set the need again", async () => {
      const client = clientWith({ "needs.wait": async () => ({ outcome: "cleared" }) });
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
    });

    it("asks again after a wait that timed out", async () => {
      const wait = vi
        .fn()
        .mockResolvedValueOnce({ outcome: "timeout" })
        .mockResolvedValueOnce({ outcome: "timeout" })
        .mockResolvedValueOnce(answered("yes"));
      const out = await run("PermissionRequest", bashInput, clientWith({ "needs.wait": wait }));
      expect(out).toEqual(decisionOut({ behavior: "allow" }));
      expect(wait).toHaveBeenCalledTimes(3);
    });

    it("a wait that throws leaves the need answerable in the window only", async () => {
      const client = clientWith({
        "needs.wait": async () => {
          throw new Error("connection lost");
        },
      });
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).toHaveBeenCalledTimes(2);
      const again = client["needs.set"].mock.calls[1]?.[0];
      expect(again.sessionId).toBe(me.id);
      expect(again.need).toMatchObject({ id: bashId, answerable: "in-window" });
      expect(again.need.expiresAt).toBeUndefined();
      expect(again.need.allowText).toBeUndefined();
    });

    it("a failing re-set does not throw", async () => {
      const set = vi.fn().mockResolvedValueOnce({}).mockRejectedValue(new Error("gone"));
      const client = clientWith({
        "needs.set": set,
        "needs.wait": async () => {
          throw new Error("x");
        },
      });
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(set).toHaveBeenCalledTimes(2);
    });

    it("running out of time sets the need again for the window only", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
        const asked: number[] = [];
        const wait = vi.fn(async (p: { timeoutMs: number }) => {
          asked.push(p.timeoutMs);
          // The whole wait passes without an answer.
          vi.setSystemTime(Date.now() + p.timeoutMs);
          return { outcome: "timeout" };
        });
        const client = clientWith({ "needs.wait": wait });
        expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
        // 3570 s in slices of at most 300 s.
        expect(Math.max(...asked)).toBeLessThanOrEqual(300_000);
        expect(asked.reduce((a, b) => a + b, 0)).toBe(3_570_000);
        expect(asked).toHaveLength(12);
        expect(client["needs.set"]).toHaveBeenCalledTimes(2);
        const first = client["needs.set"].mock.calls[0]?.[0].need;
        expect(first.expiresAt).toBe("2026-12-07T10:59:30.000Z");
        const second = client["needs.set"].mock.calls[1]?.[0].need;
        expect(second).toMatchObject({ id: bashId, answerable: "in-window" });
        expect(second.expiresAt).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it("prints nothing in a non-interactive run, and never calls the daemon", async () => {
      for (const entry of ["sdk-cli", "sdk-ts", "sdk-py"]) {
        vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", entry);
        const client = clientWith();
        expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
        expect(client["session.bind"]).not.toHaveBeenCalled();
        expect(client["needs.set"]).not.toHaveBeenCalled();
      }
      expect(markerExists()).toBe(false);
    });

    it("still works for other entrypoints (cli, vscode, unset)", async () => {
      for (const entry of ["cli", "claude-vscode", ""]) {
        vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", entry);
        const client = clientWith({ "needs.wait": async () => answered("yes") });
        expect(await run("PermissionRequest", bashInput, client)).toEqual(
          decisionOut({ behavior: "allow" }),
        );
      }
    });

    it("prints nothing without a session, and sets nothing", async () => {
      const client = clientWith({}, null);
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(false);
    });

    it("prints nothing for input that is not a tool call", async () => {
      const client = clientWith();
      expect(await run("PermissionRequest", { ...base }, client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).not.toHaveBeenCalled();
    });

    it("an older daemon (needs.set throws) prints nothing and does not wait", async () => {
      const client = clientWith({
        "needs.set": vi.fn(async () => {
          throw new Error("unknown method needs.set");
        }),
      });
      expect(await run("PermissionRequest", bashInput, client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
      expect(client["needs.wait"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(false);
    });

    it("installs end-signal handlers while it waits and removes them when it returns", async () => {
      const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
      const counts = () => signals.map((s) => process.listenerCount(s));
      const start = counts();
      let during: number[] = [];
      const client = clientWith({
        "needs.wait": async () => {
          during = counts();
          return answered("yes");
        },
      });
      await run("PermissionRequest", bashInput, client);
      expect(during).toEqual(start.map((n) => n + 1));
      expect(counts()).toEqual(start);
    });

    it("removes the handlers when the wait throws too", async () => {
      const start = process.listenerCount("SIGTERM");
      const client = clientWith({
        "needs.wait": async () => {
          throw new Error("x");
        },
      });
      await run("PermissionRequest", bashInput, client);
      expect(process.listenerCount("SIGTERM")).toBe(start);
    });

    it("clears the need and exits when Claude Code ends the hook with a signal", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      try {
        const before = new Set(process.listeners("SIGTERM"));
        let release: (v: unknown) => void = () => undefined;
        let waiting: () => void = () => undefined;
        const started = new Promise<void>((r) => {
          waiting = r;
        });
        const client = clientWith({
          "needs.wait": () => {
            waiting();
            return new Promise((r) => {
              release = r;
            });
          },
        });
        const pending = run("PermissionRequest", bashInput, client);
        await started;
        const handlerFn = process.listeners("SIGTERM").find((l) => !before.has(l));
        expect(handlerFn).toBeDefined();
        (handlerFn as () => void)();
        await vi.advanceTimersByTimeAsync(0);
        expect(client["needs.clear"]).toHaveBeenCalledWith({
          sessionId: me.id,
          id: bashId,
          reason: "cancelled",
        });
        expect(exit).toHaveBeenCalledWith(0);
        release({ outcome: "cleared" });
        await pending;
      } finally {
        exit.mockRestore();
        vi.useRealTimers();
      }
    });
  });

  describe("Notification", () => {
    const note = (type: string, message = "Claude needs your permission") => ({
      ...base,
      hook_event_name: "Notification",
      notification_type: type,
      message,
    });

    it("sets a window-only permission for a permission prompt, and writes the marker", async () => {
      const client = clientWith();
      expect(await run("Notification", note("permission_prompt"), client)).toEqual(EMPTY_OUT);
      expect(client["needs.set"]).toHaveBeenCalledWith({
        sessionId: me.id,
        need: {
          id: "cc-prompt",
          kind: "permission",
          text: "Claude needs your permission",
          answerable: "in-window",
        },
      });
      expect(markerExists()).toBe(true);
    });

    it("sets a window-only question for an elicitation dialog", async () => {
      const client = clientWith();
      await run("Notification", note("elicitation_dialog", "Fill in the form"), client);
      expect(client["needs.set"].mock.calls[0]?.[0].need).toEqual({
        id: "cc-elicitation",
        kind: "question",
        text: "Fill in the form",
        answerable: "in-window",
      });
    });

    it("skips a permission prompt when the session already shows a permission need", async () => {
      const client = clientWith({}, { ...me, needsYou: [open(bashId)] });
      await run("Notification", note("permission_prompt"), client);
      expect(client["needs.set"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(false);
    });

    it("shows an elicitation even next to a permission need", async () => {
      const client = clientWith({}, { ...me, needsYou: [open(bashId)] });
      await run("Notification", note("elicitation_dialog"), client);
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
    });

    it("skips a permission prompt when the session already shows a question need", async () => {
      const q = { ...open("q1"), kind: "question" };
      const client = clientWith({}, { ...me, needsYou: [q] });
      await run("Notification", note("permission_prompt"), client);
      expect(client["needs.set"]).not.toHaveBeenCalled();
    });

    it("shows a permission prompt next to an elicitation form", async () => {
      const form = { ...open("cc-elicitation"), kind: "question" };
      const client = clientWith({}, { ...me, needsYou: [form] });
      await run("Notification", note("permission_prompt"), client);
      expect(client["needs.set"]).toHaveBeenCalledTimes(1);
    });

    it("ignores other notification types without asking the daemon", async () => {
      const client = clientWith();
      expect(await run("Notification", note("idle_prompt"), client)).toEqual(EMPTY_OUT);
      expect(client["session.bind"]).not.toHaveBeenCalled();
      expect(client["needs.set"]).not.toHaveBeenCalled();
    });

    it("does nothing without a session, or when the daemon has no needs", async () => {
      const none = clientWith({}, null);
      await run("Notification", note("permission_prompt"), none);
      expect(none["needs.set"]).not.toHaveBeenCalled();
      const old = clientWith({
        "needs.set": async () => {
          throw new Error("unknown method");
        },
      });
      expect(await run("Notification", note("permission_prompt"), old)).toEqual(EMPTY_OUT);
      expect(markerExists()).toBe(false);
    });
  });

  describe("clearing", () => {
    const toolEvent = (event: string, extra: object = {}) => ({
      ...base,
      hook_event_name: event,
      tool_name: "Bash",
      tool_input: bashInput.tool_input,
      ...extra,
    });
    const withMarker = async () => {
      await put(marker(), "");
    };
    const withOpen = (...ids: string[]) => ({ ...me, needsYou: ids.map(open) });

    it("PostToolUse clears the call's own need and the window-only ones, and keeps others", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId, "cc-prompt", "cc-elicitation", "other"));
      await run("PostToolUse", toolEvent("PostToolUse"), client);
      expect(client["needs.clear"].mock.calls.map((c) => c[0])).toEqual([
        { sessionId: me.id, id: bashId, reason: "answered_elsewhere" },
        { sessionId: me.id, id: "cc-prompt", reason: "answered_elsewhere" },
        { sessionId: me.id, id: "cc-elicitation", reason: "answered_elsewhere" },
      ]);
      // "other" is still open, so the marker stays.
      expect(markerExists()).toBe(true);
    });

    it("removes the marker once nothing is left open", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId));
      await run("PostToolUse", toolEvent("PostToolUse"), client);
      expect(client["needs.clear"]).toHaveBeenCalledTimes(1);
      expect(markerExists()).toBe(false);
    });

    it("removes the marker without clearing when the session shows no needs", async () => {
      await withMarker();
      const client = clientWith();
      await run("PostToolUse", toolEvent("PostToolUse"), client);
      expect(client["needs.clear"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(false);
    });

    it("PostToolUseFailure clears as answered elsewhere and prints nothing", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId));
      expect(await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), client)).toEqual(
        EMPTY_OUT,
      );
      expect(client["needs.clear"]).toHaveBeenCalledWith({
        sessionId: me.id,
        id: bashId,
        reason: "answered_elsewhere",
      });
      expect(client["message.deliver"]).not.toHaveBeenCalled();
    });

    it("PermissionDenied clears as cancelled", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId));
      expect(await run("PermissionDenied", toolEvent("PermissionDenied"), client)).toEqual(
        EMPTY_OUT,
      );
      expect(client["needs.clear"]).toHaveBeenCalledWith({
        sessionId: me.id,
        id: bashId,
        reason: "cancelled",
      });
    });

    it("clears inside a subagent too, but delivers nothing there", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId));
      const out = await run("PostToolUse", toolEvent("PostToolUse", { agent_id: "sub1" }), client);
      expect(out).toEqual(EMPTY_OUT);
      expect(client["needs.clear"]).toHaveBeenCalledTimes(1);
      expect(client["message.deliver"]).not.toHaveBeenCalled();
    });

    it("a different call's PostToolUse leaves this need alone", async () => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId));
      await run(
        "PostToolUse",
        toolEvent("PostToolUse", { tool_input: { command: "pwd" } }),
        client,
      );
      expect(client["needs.clear"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(true);
    });

    it.each([
      ["UserPromptSubmit", { prompt: "hi" }],
      ["Stop", { stop_hook_active: false }],
      ["SessionEnd", {}],
    ])("%s clears every need as cancelled and removes the marker", async (event, extra) => {
      await withMarker();
      const client = clientWith({}, withOpen(bashId, "other"));
      await run(event, { ...base, hook_event_name: event, ...extra }, client);
      expect(client["needs.clear"]).toHaveBeenCalledTimes(1);
      expect(client["needs.clear"]).toHaveBeenCalledWith({ sessionId: me.id, reason: "cancelled" });
      expect(markerExists()).toBe(false);
    });

    it("without the marker the daemon gets no needs call and no extra lookup", async () => {
      const post = clientWith({}, withOpen(bashId));
      await run("PostToolUse", toolEvent("PostToolUse"), post);
      // Only the lookup for the message delivery.
      expect(post["session.bind"]).toHaveBeenCalledTimes(1);
      const fail = clientWith({}, withOpen(bashId));
      await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), fail);
      await run("PermissionDenied", toolEvent("PermissionDenied"), fail);
      expect(fail["session.bind"]).not.toHaveBeenCalled();
      for (const event of ["UserPromptSubmit", "Stop", "SessionEnd"]) {
        const c = clientWith({}, withOpen(bashId));
        await run(event, { ...base, hook_event_name: event }, c);
        expect(c["needs.clear"]).not.toHaveBeenCalled();
      }
    });

    it("the marker is per Claude Code conversation", async () => {
      await put(marker("other-conversation"), "");
      const client = clientWith({}, withOpen(bashId));
      await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), client);
      expect(client["session.bind"]).not.toHaveBeenCalled();
      expect(existsSync(marker("other-conversation"))).toBe(true);
    });

    it("follows CLAUDE_CODE_SESSION_ID for the marker", async () => {
      vi.stubEnv("CLAUDE_CODE_SESSION_ID", "from-env");
      await put(marker("from-env"), "");
      const client = clientWith({}, withOpen(bashId));
      await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), client);
      expect(client["needs.clear"]).toHaveBeenCalledTimes(1);
      expect(existsSync(marker("from-env"))).toBe(false);
    });

    it("a daemon that fails to clear never fails the hook, and the marker stays", async () => {
      await withMarker();
      const client = clientWith(
        {
          "needs.clear": async () => {
            throw new Error("down");
          },
        },
        withOpen(bashId),
      );
      expect(await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), client)).toEqual(
        EMPTY_OUT,
      );
      expect(markerExists()).toBe(true);
    });

    it("a hook without a session leaves the marker alone", async () => {
      await withMarker();
      const client = clientWith({}, null);
      await run("PostToolUseFailure", toolEvent("PostToolUseFailure"), client);
      expect(client["needs.clear"]).not.toHaveBeenCalled();
      expect(markerExists()).toBe(false);
    });

    it("a permission request then its PostToolUse leaves no marker", async () => {
      const set = vi.fn(async () => ({}));
      const clear = vi.fn(async () => ({ cleared: 1 }));
      const during = clientWith({
        "needs.set": set,
        "needs.wait": async () => ({ outcome: "cleared" }),
      });
      await run("PermissionRequest", bashInput, during);
      expect(markerExists()).toBe(true);
      const after = clientWith({ "needs.clear": clear }, withOpen(bashId));
      await run("PostToolUse", toolEvent("PostToolUse"), after);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(markerExists()).toBe(false);
    });
  });
});

describe("turnEnd (kept until the daemon has it)", () => {
  const input = {
    session_id: "conv-1",
    prompt_id: "p1",
    last_assistant_message: "Done.",
  };

  it("reads a Stop, an Interrupt and a StopFailure", () => {
    const end = claudeAdapter.turnEnd;
    expect(end?.("Stop", input)).toEqual({
      nativeId: "conv-1",
      outcome: "completed",
      finalText: "Done.",
      nativeTurnId: "p1",
    });
    expect(end?.("Interrupt", input)).toMatchObject({ outcome: "interrupted" });
    expect(
      end?.("StopFailure", { ...input, last_assistant_message: "API Error: 400 bad" }),
    ).toMatchObject({ outcome: "failed", finalText: "API Error: 400 bad" });
  });

  it("ignores other events, a subagent's failure, and input with no conversation", () => {
    const end = claudeAdapter.turnEnd;
    expect(end?.("UserPromptSubmit", input)).toBeUndefined();
    expect(end?.("StopFailure", { ...input, agent_id: "sub" })).toBeUndefined();
    expect(end?.("Stop", { prompt_id: "p1" })).toBeUndefined();
  });
});
