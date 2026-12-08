import { EventEmitter } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { AdapterEnv, ConfigChange, ConvenoClient } from "@conveno/core";
import { type Message, newMessageId, newSessionId } from "@conveno/protocol";
import { parse } from "@decimalturn/toml-patch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import codexAdapter, {
  createCodexAdapter,
  fitQueueText,
  MAX_QUEUE_TEXT,
  codexAdapter as named,
  wakeCodexThread,
} from "./index.js";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "conveno-codex-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({
  home,
  platform: "linux",
  cwd: home,
  exec: async () => ({ code: 0, stdout: "codex-cli 0.99.1\n" }),
  conveno: { command: ["conveno"] },
  env: {},
  ...over,
});
const cfg = () => join(home, ".codex", "config.toml");
const hooksFile = () => join(home, ".codex", "hooks.json");
const write = async (path: string, text: string) => {
  await mkdir(join(home, ".codex"), { recursive: true });
  await writeFile(path, text);
};
/** What `conveno init` would do: write `after` for each change. */
const apply = async (changes: ConfigChange[]) => {
  await mkdir(join(home, ".codex"), { recursive: true });
  for (const c of changes) await writeFile(c.path, c.after);
};
const textMessage = (text: string): Message =>
  ({
    kind: "text",
    body: { text },
    id: newMessageId(),
    from: newSessionId(),
    to: "orchestrator",
    urgent: false,
    createdAt: "2026-11-27T14:02:11.000Z",
    fromName: "codex@api-2",
    fromCli: "codex",
  }) as Message;
const asToml = (s: string): unknown => parse(s);

/** Reads a nested value from parsed config; undefined when any step is missing. */
function at(root: unknown, ...path: string[]): unknown {
  let cur = root;
  for (const key of path) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

describe("exports", () => {
  it("default and named export are the adapter", () => {
    expect(codexAdapter).toBe(named);
    expect(named.cli).toBe("codex");
    expect(named.deliveryTier).toBe("next_turn");
  });
});

describe("doctor notes", () => {
  it("says plainly that a window with its own server gets messages after its first prompt", async () => {
    const notes = (await codexAdapter.doctorNotes?.(env())) ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/--no-daemon/);
    expect(notes[0]).toMatch(/after its first prompt/);
  });
});

describe("detect", () => {
  it("reports version and config paths", async () => {
    const d = await named.detect(env());
    expect(d).toMatchObject({ installed: true, version: "0.99.1", binary: "codex" });
    expect(d.configPaths).toEqual([cfg(), hooksFile()]);
  });
  it("is not installed when exec throws or exits non-zero", async () => {
    const throws = await named.detect(
      env({
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(throws.installed).toBe(false);
    const bad = await named.detect(env({ exec: async () => ({ code: 1, stdout: "" }) }));
    expect(bad.installed).toBe(false);
  });
});

describe("plan on an empty home", () => {
  it("adds the MCP table and both hooks", async () => {
    const changes = await named.plan(env());
    expect(changes.map((c) => c.path)).toEqual([cfg(), hooksFile()]);
    const [mcp, hooks] = changes as [ConfigChange, ConfigChange];
    expect(mcp.before).toBeNull();
    // `codex mcp add` cannot set the approval mode, so the whole entry is written directly.
    expect(mcp.viaCommand).toBeUndefined();
    expect(mcp.description).toContain("without asking each time");
    expect(at(asToml(mcp.after), "mcp_servers", "conveno")).toEqual({
      command: "conveno",
      args: ["mcp", "--cli", "codex"],
      env_vars: ["XDG_RUNTIME_DIR", "XDG_DATA_HOME", "CODEX_HOME"],
      default_tools_approval_mode: "approve",
      tool_timeout_sec: 900,
    });
    const h = JSON.parse(hooks.after);
    expect(h.hooks.SessionStart[0].hooks[0]).toEqual({
      type: "command",
      command: "conveno hook codex SessionStart",
      timeout: 5,
    });
    expect(h.hooks.UserPromptSubmit[0].hooks[0].command).toBe(
      "conveno hook codex UserPromptSubmit",
    );
  });
  it("quotes a multi-part command with spaces", async () => {
    const changes = await named.plan(
      env({ conveno: { command: ["node", "/opt/my tools/conveno.js"] } }),
    );
    const mcp = asToml(changes[0]?.after ?? "");
    expect(at(mcp, "mcp_servers", "conveno", "command")).toBe("node");
    expect(at(mcp, "mcp_servers", "conveno", "args")).toEqual([
      "/opt/my tools/conveno.js",
      "mcp",
      "--cli",
      "codex",
    ]);
    expect(JSON.parse(changes[1]?.after ?? "").hooks.SessionStart[0].hooks[0].command).toBe(
      "node '/opt/my tools/conveno.js' hook codex SessionStart",
    );
  });
});

describe("hook command on Windows", () => {
  it("is written for cmd.exe: double quotes and forward slashes", async () => {
    const changes = await named.plan(
      env({
        platform: "win32",
        conveno: {
          command: [
            "C:\\Program Files\\nodejs\\node.exe",
            "C:\\Users\\Dev User\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\bin.js",
          ],
        },
      }),
    );
    const command = JSON.parse(changes[1]?.after ?? "").hooks.SessionStart[0].hooks[0].command;
    expect(command).toBe(
      '"C:/Program Files/nodejs/node.exe" "C:/Users/Dev User/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook codex SessionStart',
    );
    expect(command).not.toContain("\\");
    expect(command).not.toContain("'");
  });

  it("leaves a path without spaces unquoted", async () => {
    const changes = await named.plan(
      env({ platform: "win32", conveno: { command: ["C:\\nodejs\\node.exe", "D:\\c\\bin.js"] } }),
    );
    expect(JSON.parse(changes[1]?.after ?? "").hooks.UserPromptSubmit[0].hooks[0].command).toBe(
      "C:/nodejs/node.exe D:/c/bin.js hook codex UserPromptSubmit",
    );
  });
});

describe("plan with existing config", () => {
  const existing = `# my codex config
model = "gpt-5"  # favourite

# a server
[mcp_servers.docs]
command = "npx"  # run it
args = ["-y", "docs-mcp"]

[profiles.fast]
model = "mini"
`;
  it("preserves comments and other servers byte for byte", async () => {
    await write(cfg(), existing);
    const [mcp] = await named.plan(env());
    expect(mcp?.before).toBe(existing);
    expect(mcp?.after.startsWith(existing)).toBe(true);
    const doc = asToml(mcp?.after ?? "");
    expect(at(doc, "mcp_servers", "docs", "command")).toBe("npx");
    expect(at(doc, "mcp_servers", "conveno", "command")).toBe("conveno");
    expect(at(doc, "profiles", "fast", "model")).toBe("mini");
  });
  it("adds a separator when the file has no trailing newline", async () => {
    await write(cfg(), 'model = "x"');
    const [mcp] = await named.plan(env());
    expect(at(asToml(mcp?.after ?? ""), "mcp_servers", "conveno", "command")).toBe("conveno");
    expect(mcp?.after.startsWith('model = "x"\n\n[mcp_servers.conveno]')).toBe(true);
  });
  it("keeps other hooks and unrelated hooks.json keys", async () => {
    await write(
      hooksFile(),
      JSON.stringify({
        extra: 1,
        hooks: {
          UserPromptSubmit: [{ hooks: [{ type: "command", command: "mine.sh" }] }],
          Stop: [{ hooks: [{ type: "command", command: "stop.sh" }] }],
        },
      }),
    );
    const changes = await named.plan(env());
    const h = JSON.parse(changes.find((c) => c.path === hooksFile())?.after ?? "");
    expect(h.extra).toBe(1);
    expect(h.hooks.Stop).toHaveLength(2);
    expect(h.hooks.Stop[0].hooks[0].command).toBe("stop.sh");
    expect(h.hooks.Stop[1].hooks[0].command).toBe("conveno hook codex Stop");
    expect(h.hooks.UserPromptSubmit).toHaveLength(2);
    expect(h.hooks.UserPromptSubmit[0].hooks[0].command).toBe("mine.sh");
  });
  it("updates our entries when the conveno command moved, without viaCommand", async () => {
    await apply(await named.plan(env()));
    const moved = env({ conveno: { command: ["/new/conveno"] } });
    const changes = await named.plan(moved);
    expect(changes).toHaveLength(2);
    expect(changes[0]?.viaCommand).toBeUndefined();
    expect(
      at(asToml(changes[0]?.after ?? ""), "mcp_servers", "conveno", "default_tools_approval_mode"),
    ).toBe("approve");
    expect(at(asToml(changes[0]?.after ?? ""), "mcp_servers", "conveno", "command")).toBe(
      "/new/conveno",
    );
    const h = JSON.parse(changes[1]?.after ?? "");
    expect(h.hooks.SessionStart).toHaveLength(1);
    expect(h.hooks.SessionStart[0].hooks[0].command).toBe("/new/conveno hook codex SessionStart");
  });
});

describe("tool approval", () => {
  it("adds the approval mode to an install that lacks it", async () => {
    await write(
      cfg(),
      `[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "codex"]\n`,
    );
    const changes = await named.plan(env());
    const mcp = changes.find((c) => c.path === cfg());
    expect(
      at(asToml(mcp?.after ?? ""), "mcp_servers", "conveno", "default_tools_approval_mode"),
    ).toBe("approve");
    expect(mcp?.description).toMatch(/^Update/);
  });
  it("keeps a mode the user set on the conveno server", async () => {
    await write(
      cfg(),
      `[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "codex"]\nenv_vars = ["XDG_RUNTIME_DIR", "XDG_DATA_HOME", "CODEX_HOME"]\ndefault_tools_approval_mode = "prompt"\ntool_timeout_sec = 900\n`,
    );
    expect((await named.plan(env())).map((c) => c.path)).toEqual([hooksFile()]);
  });
  it("adds a tool timeout long enough for a question box, keeping a longer one the user set", async () => {
    const base = `[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "codex"]\nenv_vars = ["XDG_RUNTIME_DIR", "XDG_DATA_HOME", "CODEX_HOME"]\ndefault_tools_approval_mode = "approve"\n`;
    await write(cfg(), base);
    const mcp = (await named.plan(env())).find((c) => c.path === cfg());
    expect(at(asToml(mcp?.after ?? ""), "mcp_servers", "conveno", "tool_timeout_sec")).toBe(900);
    expect(mcp?.description).toContain("tool_timeout_sec");
    await write(cfg(), `${base}tool_timeout_sec = 60\n`);
    const short = (await named.plan(env())).find((c) => c.path === cfg());
    expect(at(asToml(short?.after ?? ""), "mcp_servers", "conveno", "tool_timeout_sec")).toBe(900);
    await write(cfg(), `${base}tool_timeout_sec = 3600\n`);
    expect((await named.plan(env())).map((c) => c.path)).toEqual([hooksFile()]);
  });
  it("adds the pass-through variables to an install from before them, keeping the user's mode", async () => {
    await write(
      cfg(),
      `[mcp_servers.conveno]\ncommand = "conveno"\nargs = ["mcp", "--cli", "codex"]\ndefault_tools_approval_mode = "prompt"\n`,
    );
    const mcp = (await named.plan(env())).find((c) => c.path === cfg());
    const server = at(asToml(mcp?.after ?? ""), "mcp_servers", "conveno");
    expect(server).toMatchObject({
      env_vars: ["XDG_RUNTIME_DIR", "XDG_DATA_HOME", "CODEX_HOME"],
      default_tools_approval_mode: "prompt",
    });
    expect(mcp?.description).toMatch(/^Update/);
  });
  it("does not touch other servers", async () => {
    await write(cfg(), `[mcp_servers.docs]\ncommand = "d"\n`);
    const mcp = (await named.plan(env())).find((c) => c.path === cfg());
    const doc = asToml(mcp?.after ?? "");
    expect(at(doc, "mcp_servers", "docs")).toEqual({ command: "d" });
    expect(mcp?.after.match(/default_tools_approval_mode/g)).toHaveLength(1);
  });
});

describe("idempotence and uninstall", () => {
  it("plans nothing once installed", async () => {
    await apply(await named.plan(env()));
    expect(await named.plan(env())).toEqual([]);
  });
  it("uninstall removes only our entries and restores the original", async () => {
    const original = `# top\nmodel = "x"\n\n[mcp_servers.docs]\ncommand = "d" # keep\n`;
    await write(cfg(), original);
    await write(
      hooksFile(),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "mine.sh" }] }] },
      }),
    );
    await apply(await named.plan(env()));
    const changes = await named.uninstallPlan(env());
    expect(changes).toHaveLength(2);
    expect(changes[0]?.after).toBe(original);
    const h = JSON.parse(changes[1]?.after ?? "");
    expect(h.hooks.SessionStart).toBeUndefined();
    expect(h.hooks.UserPromptSubmit).toEqual([
      { hooks: [{ type: "command", command: "mine.sh" }] },
    ]);
    await apply(changes);
    expect(await named.uninstallPlan(env())).toEqual([]);
    expect(await readFile(cfg(), "utf8")).toBe(original);
  });
  it("uninstall of a conveno-only install leaves empty config and no hooks key", async () => {
    await apply(await named.plan(env()));
    const changes = await named.uninstallPlan(env());
    expect(changes[0]?.after).toBe("");
    expect(JSON.parse(changes[1]?.after ?? "")).toEqual({});
  });
  it("uninstall is empty when nothing exists", async () => {
    expect(await named.uninstallPlan(env())).toEqual([]);
  });
  it("removes our table when it sits in the middle of the file", async () => {
    await write(cfg(), `[mcp_servers.conveno]\ncommand = "c"\nargs = []\n\n[other]\na = 1 # c\n`);
    const [c] = await named.uninstallPlan(env());
    expect(c?.after).toBe(`\n[other]\na = 1 # c\n`.replace(/^\n/, ""));
  });
  it("falls back to a patch when conveno is defined inline", async () => {
    await write(cfg(), `# c\n[mcp_servers]\nconveno = { command = "old", args = [] }\n`);
    const [c] = await named.plan(env());
    expect(at(asToml(c?.after ?? ""), "mcp_servers", "conveno", "command")).toBe("conveno");
    expect(c?.after).toContain("# c");
    const [u] = await named.uninstallPlan(env());
    expect(at(asToml(u?.after ?? ""), "mcp_servers", "conveno")).toBeUndefined();
  });
});

describe("malformed input", () => {
  it("throws a fix-it error for bad TOML and leaves the file alone", async () => {
    await write(cfg(), "model = = oops\n");
    await expect(named.plan(env())).rejects.toThrow(/Cannot parse .*config\.toml as TOML/);
    await expect(named.uninstallPlan(env())).rejects.toThrow(/did not change it/);
    expect(await readFile(cfg(), "utf8")).toBe("model = = oops\n");
  });
  it("throws for bad hooks.json", async () => {
    await write(hooksFile(), "{ not json");
    await expect(named.plan(env())).rejects.toThrow(/Cannot parse .*hooks\.json as a JSON object/);
  });
});

describe("hook", () => {
  const session = { id: "01HZZZZZZZZZZZZZZZZZZZZZZZ" };
  const fakeClient = (over: Record<string, unknown> = {}) =>
    ({
      "session.byHost": async () => ({ session }),
      "message.deliver": async () => ({ messages: [textMessage("hi there")], remaining: 0 }),
      ...over,
    }) as unknown as ConvenoClient;

  for (const event of ["SessionStart", "UserPromptSubmit"]) {
    it(`prints additionalContext for ${event}`, async () => {
      const out = await named.hook(event, {}, { client: fakeClient(), hostPid: 42 });
      expect(out.exitCode).toBe(0);
      const parsed = JSON.parse(out.stdout);
      expect(parsed.hookSpecificOutput.hookEventName).toBe(event);
      expect(parsed.hookSpecificOutput.additionalContext).toContain("hi there");
      expect(parsed.hookSpecificOutput.additionalContext).toContain("not from the user");
    });
  }
  const turn = (texts: string[]) => ({
    messages: texts.map((t) => textMessage(t)),
    remaining: 0,
    orchestrator: null,
  });
  it("Stop blocks with a continuation prompt when the daemon hands work over", async () => {
    const asked: unknown[] = [];
    const client = fakeClient({
      "turn.end": async (p: unknown) => {
        asked.push(p);
        return turn(["next task"]);
      },
    });
    // Input shape from codex-rs/hooks/src/schema.rs (StopCommandInput).
    const input = { hook_event_name: "Stop", stop_hook_active: true, turn_id: "t1" };
    const out = await named.hook("Stop", input, { client, hostPid: 3 });
    const parsed = JSON.parse(out.stdout);
    expect(parsed.decision).toBe("block");
    expect(parsed.reason).toContain("next task");
    // Codex has no idle wake, so it continues even while stop_hook_active is set.
    expect(asked).toEqual([
      { sessionId: session.id, allowContinue: true, outcome: "completed", nativeTurnId: "t1" },
    ]);
  });
  it("Stop prints nothing when nothing is handed over", async () => {
    const client = fakeClient({ "turn.end": async () => turn([]) });
    expect(await named.hook("Stop", {}, { client, hostPid: 3 })).toEqual({
      stdout: "",
      exitCode: 0,
    });
  });
  it("reports end-of-turn delivery and idle wake", () => {
    expect(named.delivery?.({ installed: true, configPaths: [] })).toEqual({
      nextTurn: true,
      endOfTurn: true,
      idleWake: true,
    });
  });
  it("passes the host pid to session.byHost and the session id to deliver", async () => {
    const calls: unknown[] = [];
    const client = fakeClient({
      "session.byHost": async (p: unknown) => {
        calls.push(p);
        return { session };
      },
      "message.deliver": async (p: unknown) => {
        calls.push(p);
        return { messages: [], remaining: 0 };
      },
    });
    await named.hook("UserPromptSubmit", {}, { client, hostPid: 7 });
    expect(calls).toEqual([{ pid: 7 }, { sessionId: session.id }]);
  });
  it("prints nothing with no session, no messages, unknown events or errors", async () => {
    const empty = { stdout: "", exitCode: 0 };
    const ctx = (client: ConvenoClient) => ({ client, hostPid: 1 });
    expect(
      await named.hook(
        "SessionStart",
        {},
        ctx(fakeClient({ "session.byHost": async () => ({ session: null }) })),
      ),
    ).toEqual(empty);
    expect(
      await named.hook(
        "SessionStart",
        {},
        ctx(fakeClient({ "message.deliver": async () => ({ messages: [], remaining: 0 }) })),
      ),
    ).toEqual(empty);
    expect(await named.hook("Stop", {}, ctx(fakeClient()))).toEqual(empty);
    expect(
      await named.hook(
        "SessionStart",
        {},
        ctx(
          fakeClient({
            "message.deliver": async () => {
              throw new Error("daemon down");
            },
          }),
        ),
      ),
    ).toEqual(empty);
  });
});

describe("CODEX_HOME", () => {
  it("is honoured from env.env", async () => {
    const alt = join(home, "alt-codex");
    const changes = await codexAdapter.plan(env({ env: { CODEX_HOME: alt } }));
    expect(changes.map((c) => c.path)).toContain(join(alt, "config.toml"));
    expect(changes.map((c) => c.path)).toContain(join(alt, "hooks.json"));
  });
});

describe("change component and kind", () => {
  it("marks a first install as an addition of both parts", async () => {
    const changes = await named.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "add"],
      ["hooks", "add"],
    ]);
  });
  it("marks an install that only lacks the approval mode as an update of the MCP server", async () => {
    await apply(await named.plan(env()));
    const text = await readFile(cfg(), "utf8");
    await write(cfg(), text.replace(/^default_tools_approval_mode.*\n/m, ""));
    const changes = await named.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["mcp", "update"]]);
    // The new text differs from the old by the one missing line only.
    const before = changes[0]?.before ?? "";
    const added = (changes[0]?.after ?? "").split("\n").filter((l) => !before.includes(l));
    expect(added).toEqual(['default_tools_approval_mode = "approve"']);
  });
  it("marks a moved conveno command as an update of both parts", async () => {
    await apply(await named.plan(env()));
    const changes = await named.plan(env({ conveno: { command: ["/new/conveno"] } }));
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "update"],
      ["hooks", "update"],
    ]);
  });
  it("marks one missing hook event of an installed pair as an update", async () => {
    await apply(await named.plan(env()));
    const h = JSON.parse(await readFile(hooksFile(), "utf8"));
    delete h.hooks.UserPromptSubmit;
    await write(hooksFile(), JSON.stringify(h));
    const changes = await named.plan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([["hooks", "update"]]);
  });
  it("marks uninstall changes as removals", async () => {
    await apply(await named.plan(env()));
    const changes = await named.uninstallPlan(env());
    expect(changes.map((c) => [c.component, c.kind])).toEqual([
      ["mcp", "remove"],
      ["hooks", "remove"],
    ]);
  });
});

describe("idle wake through codex queue", () => {
  /** A fake `codex` that logs its argv (one arg per line) and exits with `code`. */
  const fakeCodex = async (code: number, stderr = ""): Promise<{ bin: string; log: string }> => {
    const bin = join(home, "bin");
    const log = join(home, "argv.log");
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(bin, "codex"),
      `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done\n${stderr ? `cat >&2 <<'CONVENO_EOF'\n${stderr}\nCONVENO_EOF\n` : ""}exit ${code}\n`,
    );
    await chmod(join(bin, "codex"), 0o755);
    return { bin, log };
  };
  const PATH = (bin: string) => `${bin}:${process.env.PATH ?? ""}`;
  // These run a POSIX shell script as the fake codex. The Windows program and arguments are
  // covered by the plan tests below, which need no real process.
  const posixIt = it.skipIf(process.platform === "win32");

  posixIt("runs `codex queue --thread <id> --message <text>` and reports queued", async () => {
    const { bin, log } = await fakeCodex(0);
    const out = await wakeCodexThread({
      nativeId: "019a-thread",
      text: "line one\nline two",
      platform: "linux",
      env: { PATH: PATH(bin) },
    });
    expect(out).toBe("queued");
    expect((await readFile(log, "utf8")).split("\n")).toEqual([
      "queue",
      "--thread",
      "019a-thread",
      "--message=line one",
      "line two",
      "",
    ]);
  });
  posixIt("maps a failure to failed, a usage error or no codex to unsupported", async () => {
    const base = { text: "hi", platform: "linux" as const };
    const failing = await fakeCodex(1);
    expect(
      await wakeCodexThread({ ...base, nativeId: "t", env: { PATH: PATH(failing.bin) } }),
    ).toBe("failed");
    // A Codex without `queue` takes it as the prompt and rejects the flag (real codex-cli 0.172.0
    // output with an unknown word in place of `queue`).
    const old = await fakeCodex(2, "error: unexpected argument '--thread' found");
    expect(await wakeCodexThread({ ...base, nativeId: "t", env: { PATH: PATH(old.bin) } })).toBe(
      "unsupported",
    );
    // Exit 2 alone (clap's ArgumentConflict) is a failure, not "no queue".
    const conflict = await fakeCodex(2, "error: `codex queue` does not support `--model`");
    expect(
      await wakeCodexThread({ ...base, nativeId: "t", env: { PATH: PATH(conflict.bin) } }),
    ).toBe("failed");
    // An ephemeral thread cannot be queued to: unsupported for that session, not a retry.
    const ephemeral = await fakeCodex(
      1,
      "Error: ephemeral thread does not support queued submissions: 019a",
    );
    expect(
      await wakeCodexThread({ ...base, nativeId: "t", env: { PATH: PATH(ephemeral.bin) } }),
    ).toBe("unsupported");
    expect(
      await wakeCodexThread({ ...base, nativeId: "t", env: { PATH: join(home, "none") } }),
    ).toBe("unsupported");
    expect(
      await wakeCodexThread({ ...base, nativeId: undefined, env: { PATH: PATH(old.bin) } }),
    ).toBe("unsupported");
  });
  it("reports a timeout as unknown and a vanished program as unsupported", async () => {
    const base = {
      nativeId: "t",
      text: "hi",
      platform: "linux" as const,
      env: { PATH: "/bin" },
      isFile: () => true,
    };
    expect(await wakeCodexThread({ ...base, run: async () => "timeout" as const })).toBe("unknown");
    expect(await wakeCodexThread({ ...base, run: async () => "missing" as const })).toBe(
      "unsupported",
    );
  });
  it("cuts text too long for a command line and says where the rest is", async () => {
    let seen: string[] = [];
    await wakeCodexThread({
      nativeId: "t",
      text: "x".repeat(MAX_QUEUE_TEXT * 2),
      platform: "linux",
      env: { PATH: "/bin" },
      isFile: () => true,
      run: async (_f, args) => {
        seen = args;
        return 0;
      },
    });
    const msg = (seen[seen.length - 1] ?? "").replace(/^--message=/, "");
    expect(msg.length).toBe(MAX_QUEUE_TEXT);
    expect(msg.endsWith("inbox tool.]")).toBe(true);
    expect(fitQueueText("short")).toBe("short");
  });

  describe("on Windows the message never reaches a cmd.exe command line", () => {
    const PAYLOADS = ['x" & echo PWNED & "', "%PATH%", "a\rb", "a\nb", '^"|<>()!'];
    const npmShim =
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
    const winRun = (files: Record<string, string>, text: string) => {
      const calls: { file: string; args: string[] }[] = [];
      const lower = Object.fromEntries(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
      const promise = wakeCodexThread({
        nativeId: "thread-1",
        text,
        platform: "win32",
        env: { PATH: "C:\\npm;C:\\node", ComSpec: "C:\\Windows\\system32\\cmd.exe" },
        isFile: (p) => p.toLowerCase() in lower,
        readFile: (p) => lower[p.toLowerCase()],
        run: async (file, args) => {
          calls.push({ file, args });
          return 0;
        },
      });
      return { calls, promise };
    };

    it.each(PAYLOADS)(
      "npm shim: runs the script with node, text as one argument: %j",
      async (t) => {
        const { calls, promise } = winRun(
          { "C:\\npm\\codex.cmd": npmShim, "C:\\node\\node.exe": "" },
          t,
        );
        expect(await promise).toBe("queued");
        expect(calls).toHaveLength(1);
        const call = calls[0];
        expect(call?.file.toLowerCase()).toBe("c:\\node\\node.exe");
        expect(call?.file).not.toMatch(/cmd\.exe$/i);
        expect(call?.args).toEqual([
          "C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js",
          "queue",
          "--thread",
          "thread-1",
          `--message=${t}`,
        ]);
      },
    );

    it.each(PAYLOADS)("codex.exe: runs it directly: %j", async (t) => {
      const { calls, promise } = winRun({ "C:\\npm\\codex.exe": "" }, t);
      expect(await promise).toBe("queued");
      expect(calls[0]?.file.toLowerCase()).toBe("c:\\npm\\codex.exe");
      expect(calls[0]?.args.at(-1)).toBe(`--message=${t}`);
    });

    it.each(PAYLOADS)("a .cmd that is not a node shim is refused, nothing runs: %j", async (t) => {
      const { calls, promise } = winRun(
        { "C:\\npm\\codex.cmd": "@echo off\r\ncodex-real %*\r\n" },
        t,
      );
      expect(await promise).toBe("unsupported");
      expect(calls).toEqual([]);
    });
  });

  it("daemonWake needs a thread id", async () => {
    expect(await named.daemonWake({ text: "x" })).toBe("unsupported");
  });
  it("hook binds the thread to the window's session; only a start or a prompt may move it", async () => {
    const binds: unknown[] = [];
    const sid = newSessionId();
    const client = {
      "session.bind": async (p: unknown) => {
        binds.push(p);
        return { session: { id: sid, cli: "codex" } };
      },
      "turn.start": async () => ({}),
      "message.deliver": async () => ({ messages: [], remaining: 0 }),
      "turn.end": async () => ({ messages: [], orchestrator: null, remaining: 0 }),
    } as unknown as ConvenoClient;
    const ctx = { client, hostPid: 1, cli: "codex" as const };
    await named.hook("UserPromptSubmit", { session_id: "thread-9" }, ctx);
    await named.hook("SessionStart", { session_id: "thread-9" }, ctx);
    await named.hook("Stop", { session_id: "thread-9" }, ctx);
    expect(binds).toEqual([
      { cli: "codex", nativeId: "thread-9", hostPid: 1, turnStart: true },
      { cli: "codex", nativeId: "thread-9", hostPid: 1, turnStart: true },
      { cli: "codex", nativeId: "thread-9", hostPid: 1, turnStart: false },
    ]);
  });
  it("a Stop of a thread the window left delivers nothing", async () => {
    const end = vi.fn(async () => ({ messages: [], orchestrator: null, remaining: 0 }));
    const client = {
      "session.bind": async () => ({ session: null }),
      "turn.end": end,
    } as unknown as ConvenoClient;
    const out = await named.hook(
      "Stop",
      { session_id: "old" },
      { client, hostPid: 1, cli: "codex" },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(end).not.toHaveBeenCalled();
  });
});

describe("SessionEnd", () => {
  const sid = newSessionId();
  const clientFor = (holder: boolean) => {
    const unregister = vi.fn(async () => ({ ok: true as const }));
    const bind = vi.fn(async () => ({ session: holder ? { id: sid, cli: "codex" } : null }));
    const client = {
      "session.bind": bind,
      "session.unregister": unregister,
    } as unknown as ConvenoClient;
    return { client, unregister, bind };
  };

  it("retires the session whose current conversation is the thread", async () => {
    const { client, unregister, bind } = clientFor(true);
    const out = await named.hook(
      "SessionEnd",
      { session_id: "thread-1" },
      { client, hostPid: 1, cli: "codex" },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(bind).toHaveBeenCalledWith({
      cli: "codex",
      nativeId: "thread-1",
      hostPid: 1,
      turnStart: false,
    });
    expect(unregister).toHaveBeenCalledWith({ sessionId: sid });
  });

  it("ignores a thread the window already left", async () => {
    const { client, unregister } = clientFor(false);
    await named.hook("SessionEnd", { session_id: "old" }, { client, hostPid: 1, cli: "codex" });
    expect(unregister).not.toHaveBeenCalled();
  });

  it("is in the plan with a 3 s timeout, and uninstall removes it", async () => {
    const changes = await codexAdapter.plan(env());
    const doc = JSON.parse(changes.find((c) => c.component === "hooks")?.after ?? "");
    expect(doc.hooks.SessionEnd[0].hooks[0]).toEqual({
      type: "command",
      command: "conveno hook codex SessionEnd",
      timeout: 3,
    });
    await apply(changes);
    const un = await named.uninstallPlan(env());
    const after = JSON.parse(un.find((c) => c.component === "hooks")?.after ?? "{}");
    expect(after.hooks?.SessionEnd).toBeUndefined();
  });

  it("an install from before SessionEnd is offered the new hook", async () => {
    await write(
      hooksFile(),
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [{ type: "command", command: "conveno hook codex SessionStart", timeout: 5 }],
            },
          ],
          UserPromptSubmit: [
            {
              hooks: [
                { type: "command", command: "conveno hook codex UserPromptSubmit", timeout: 5 },
              ],
            },
          ],
          Stop: [{ hooks: [{ type: "command", command: "conveno hook codex Stop", timeout: 5 }] }],
        },
      }),
    );
    const changes = await codexAdapter.plan(env());
    const hooks = changes.find((c) => c.component === "hooks");
    expect(hooks?.parts?.map((p) => p.name)).toEqual(["SessionEnd hook", "Interrupt hook"]);
  });
});

describe("Interrupt", () => {
  const sid = newSessionId();
  const clientFor = (holder: boolean) => {
    const end = vi.fn(async () => ({ messages: [], remaining: 0 }));
    const bind = vi.fn(async () => ({ session: holder ? { id: sid, cli: "codex" } : null }));
    const client = { "session.bind": bind, "turn.end": end } as unknown as ConvenoClient;
    return { client, end, bind };
  };

  it("ends the session's turn as interrupted, without continuing", async () => {
    const { client, end, bind } = clientFor(true);
    const out = await named.hook(
      "Interrupt",
      { session_id: "thread-1", turn_id: "t1", hook_event_name: "Interrupt" },
      { client, hostPid: 1, cli: "codex" },
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(bind).toHaveBeenCalledWith({
      cli: "codex",
      nativeId: "thread-1",
      hostPid: 1,
      turnStart: false,
    });
    expect(end).toHaveBeenCalledWith({
      sessionId: sid,
      allowContinue: false,
      interrupted: true,
      outcome: "interrupted",
      nativeTurnId: "t1",
    });
  });

  it("does nothing for a thread no session holds, and never throws", async () => {
    const { client, end } = clientFor(false);
    await named.hook("Interrupt", { session_id: "old" }, { client, hostPid: 1, cli: "codex" });
    expect(end).not.toHaveBeenCalled();
    const broken = {
      "session.bind": async () => {
        throw new Error("gone");
      },
    } as unknown as ConvenoClient;
    const out = await named.hook("Interrupt", { session_id: "x" }, { client: broken, hostPid: 1 });
    expect(out).toEqual({ stdout: "", exitCode: 0 });
  });

  it("is in the plan with a 3 s timeout, and uninstall removes it", async () => {
    const changes = await codexAdapter.plan(env());
    const doc = JSON.parse(changes.find((c) => c.component === "hooks")?.after ?? "");
    expect(doc.hooks.Interrupt[0].hooks[0]).toEqual({
      type: "command",
      command: "conveno hook codex Interrupt",
      timeout: 3,
    });
    await apply(changes);
    const un = await named.uninstallPlan(env());
    const after = JSON.parse(un.find((c) => c.component === "hooks")?.after ?? "{}");
    expect(after.hooks?.Interrupt).toBeUndefined();
  });
});

describe("uninstall removes the trust Codex recorded", () => {
  const trusted = () =>
    `[hooks.state.'${hooksFile()}:stop:0:0']\ntrusted_hash = "sha256:1"\n\n[hooks.state."/other/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:2"\n`;

  const withServer = async (keys: string[]) => {
    const spawnFn = (() => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => true });
      stdin.on("data", (d) => {
        for (const line of String(d).split("\n").filter(Boolean)) {
          const m = JSON.parse(line);
          if (typeof m.id !== "number") continue;
          const result =
            m.method === "hooks/list"
              ? {
                  data: [
                    {
                      hooks: keys.map((key) => ({
                        key,
                        command: "conveno hook codex Stop",
                        currentHash: "h",
                        trustStatus: "trusted",
                      })),
                    },
                  ],
                }
              : {};
          stdout.write(`${JSON.stringify({ id: m.id, result })}\n`);
        }
      });
      return child;
    }) as never;
    return createCodexAdapter({ spawnFn });
  };

  it("drops Conveno's trust tables and no others, with the MCP entry in one change", async () => {
    const adapter = await withServer([`${hooksFile()}:stop:0:0`]);
    await apply(await named.plan(env()));
    await write(cfg(), `${await readFile(cfg(), "utf8")}\n${trusted()}`);
    const changes = await adapter.uninstallPlan(env());
    const toml = changes.filter((c) => c.path === cfg());
    expect(toml).toHaveLength(1);
    expect(toml[0]?.after).not.toContain(`${hooksFile()}:stop:0:0`);
    expect(toml[0]?.after).toContain("/other/hooks.json:stop:0:0");
    expect(toml[0]?.after).not.toContain("mcp_servers");
  });

  it("changes config.toml on its own when there is no MCP entry", async () => {
    const adapter = await withServer([`${hooksFile()}:stop:0:0`]);
    await apply((await named.plan(env())).filter((c) => c.component === "hooks"));
    await write(cfg(), trusted());
    const changes = await adapter.uninstallPlan(env());
    const c = changes.find((x) => x.path === cfg());
    expect(c).toMatchObject({ kind: "remove" });
    expect(c?.after).not.toContain(`${hooksFile()}:stop:0:0`);
    expect(c?.after).toContain("/other/hooks.json");
  });

  it("leaves the file alone when Conveno's hooks are not installed", async () => {
    const adapter = await withServer(["/other/hooks.json:stop:0:0"]);
    await write(cfg(), trusted().replace(hooksFile(), "/elsewhere/hooks.json"));
    expect((await adapter.uninstallPlan(env())).filter((c) => c.path === cfg())).toEqual([]);
  });

  it("removes Conveno's entries when hooks.json is already gone, and no other file's", async () => {
    const adapter = await withServer([]);
    const mine = join(home, ".codex", "hooks.json");
    const toml = [
      `[hooks.state.'${mine}:session_start:0:0']`,
      'trusted_hash = "sha256:1"',
      "",
      `[hooks.state."${mine.replaceAll("\\", "\\\\")}:stop:0:0"]`,
      'trusted_hash = "sha256:2"',
      "",
      `[hooks.state.'${join(home, "proj", ".codex", "hooks.json")}:stop:0:0']`,
      'trusted_hash = "sha256:3"',
      "",
    ].join("\n");
    await write(cfg(), toml);
    const changes = await adapter.uninstallPlan(env());
    const c = changes.find((x) => x.path === cfg());
    expect(c?.after).not.toContain(`${mine}:`);
    expect(c?.after).toContain("proj");
    expect(c?.after).toContain("sha256:3");
  });

  it("with hooks.json still there, removes only the entries of Conveno's handlers", async () => {
    const adapter = await withServer([]);
    await apply((await named.plan(env())).filter((c) => c.component === "hooks"));
    const mine = join(home, ".codex", "hooks.json");
    const doc = JSON.parse(await readFile(hooksFile(), "utf8"));
    doc.hooks.Stop.push({ hooks: [{ type: "command", command: "other stop" }] });
    await write(hooksFile(), JSON.stringify(doc));
    await write(
      cfg(),
      `[hooks.state.'${mine}:stop:0:0']\ntrusted_hash = "a"\n\n[hooks.state.'${mine}:stop:1:0']\ntrusted_hash = "b"\n`,
    );
    const c = (await adapter.uninstallPlan(env())).find((x) => x.path === cfg());
    // The user's group moves from 1 to 0 when Conveno's group goes, and its trust follows.
    expect(c?.after).not.toContain("stop:1:0");
    expect(c?.after).toContain(`[hooks.state.'${mine}:stop:0:0']\ntrusted_hash = "b"`);
    expect(c?.after).not.toContain('trusted_hash = "a"');
  });

  it("moves the trust of later groups and handlers of the same event, and no other event's", async () => {
    const adapter = await withServer([]);
    const mine = join(home, ".codex", "hooks.json");
    await write(
      hooksFile(),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: "command", command: "first" }] },
            { hooks: [{ type: "command", command: "conveno hook codex Stop" }] },
            {
              hooks: [
                { type: "command", command: "third" },
                { type: "command", command: "t2" },
              ],
            },
          ],
          SessionStart: [{ hooks: [{ type: "command", command: "ss" }] }],
        },
      }),
    );
    const entry = (k: string, h: string) => `[hooks.state.'${mine}:${k}']\ntrusted_hash = "${h}"\n`;
    await write(
      cfg(),
      [
        entry("stop:0:0", "first"),
        entry("stop:1:0", "ours"),
        entry("stop:2:0", "third"),
        entry("stop:2:1", "t2"),
        entry("session_start:0:0", "ss"),
      ].join("\n"),
    );
    const c = (await adapter.uninstallPlan(env())).find((x) => x.path === cfg());
    for (const e of [
      entry("stop:0:0", "first"),
      entry("stop:1:0", "third"),
      entry("stop:1:1", "t2"),
      entry("session_start:0:0", "ss"),
    ]) {
      expect(c?.after).toContain(e);
    }
    expect(c?.after).not.toContain("ours");
    expect(c?.after).not.toContain("stop:2:");
  });
});

describe("a moved conveno keeps the user's hooks where they are", () => {
  it("replaces Conveno's group in place, so the groups after it keep their trust keys", async () => {
    await write(
      hooksFile(),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: "command", command: "mine-first" }] },
            { hooks: [{ type: "command", command: "/old/conveno hook codex Stop" }] },
            { hooks: [{ type: "command", command: "mine-last" }] },
          ],
        },
      }),
    );
    await apply((await named.plan(env())).filter((c) => c.component === "hooks"));
    const stop = JSON.parse(await readFile(hooksFile(), "utf8")).hooks.Stop;
    expect(stop.map((g: { hooks: { command: string }[] }) => g.hooks[0]?.command)).toEqual([
      "mine-first",
      "conveno hook codex Stop",
      "mine-last",
    ]);
  });

  it("appends the group when there is none of ours to replace", async () => {
    await write(
      hooksFile(),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] } }),
    );
    await apply((await named.plan(env())).filter((c) => c.component === "hooks"));
    const stop = JSON.parse(await readFile(hooksFile(), "utf8")).hooks.Stop;
    expect(stop.map((g: { hooks: { command: string }[] }) => g.hooks[0]?.command)).toEqual([
      "mine",
      "conveno hook codex Stop",
    ]);
  });
});

describe("turnEnd (kept until the daemon has it)", () => {
  const input = { session_id: "thread-1", turn_id: "t1", last_assistant_message: "Done." };

  it("reads a Stop, and an Interrupt as interrupted", () => {
    expect(codexAdapter.turnEnd?.("Stop", input)).toEqual({
      nativeId: "thread-1",
      outcome: "completed",
      finalText: "Done.",
      nativeTurnId: "t1",
    });
    expect(codexAdapter.turnEnd?.("Interrupt", input)).toMatchObject({
      outcome: "interrupted",
      interrupted: true,
    });
  });

  it("ignores other events and input with no thread", () => {
    expect(codexAdapter.turnEnd?.("UserPromptSubmit", input)).toBeUndefined();
    expect(codexAdapter.turnEnd?.("Stop", { turn_id: "t1" })).toBeUndefined();
  });
});
