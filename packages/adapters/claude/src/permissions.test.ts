import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEnv, HookContext } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import claudeAdapter, { HOOK_EVENTS } from "./index.js";
import { callFromInput, PERMISSION_TIMEOUT_SECONDS, permissionHook } from "./permissions.js";

describe("callFromInput", () => {
  it("reads a Bash request", () => {
    expect(
      callFromInput({
        hook_event_name: "PermissionRequest",
        tool_name: "Bash",
        tool_input: { command: "rm -rf node_modules", description: "Remove node_modules" },
        cwd: "/r",
      }),
    ).toEqual({
      tool: "Bash",
      command: "rm -rf node_modules",
      description: "Remove node_modules",
      cwd: "/r",
    });
  });

  it("reads the file of an edit tool", () => {
    expect(
      callFromInput({ tool_name: "Edit", tool_input: { file_path: "/r/a.ts" }, cwd: "/r" }),
    ).toEqual({ tool: "Edit", paths: ["/r/a.ts"], cwd: "/r" });
    expect(
      callFromInput({ tool_name: "NotebookEdit", tool_input: { notebook_path: "/r/n.ipynb" } }),
    ).toMatchObject({ paths: ["/r/n.ipynb"] });
  });

  it("returns null for input that is not a tool request", () => {
    expect(callFromInput({})).toBeNull();
    expect(callFromInput("x")).toBeNull();
    expect(callFromInput(null)).toBeNull();
  });
});

describe("permissionHook", () => {
  const ctx = (client: Record<string, unknown>): HookContext => ({
    hostPid: 1,
    client: client as never,
  });

  it("prints nothing when the relay does not decide, so Claude Code asks as usual", async () => {
    const out = await permissionHook(
      { tool_name: "Bash", tool_input: { command: "ls" } },
      ctx({
        "session.byHost": async () => ({ session: { id: "x" } }),
        "permission.request": async () => ({ relay: false, reason: "off" }),
      }),
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
    expect(await permissionHook({}, ctx({}))).toEqual({ stdout: "", exitCode: 0 });
  });

  it("prints Claude Code's decision object for an answer", async () => {
    const t = { id: "T", status: "answered", answer: "allow", answeredBy: "human" };
    const out = await permissionHook(
      { tool_name: "Bash", tool_input: { command: "ls" } },
      ctx({
        "session.byHost": async () => ({ session: { id: "x" } }),
        "permission.request": async () => ({ relay: true, ticket: { ...t, status: "open" } }),
        "ticket.list": async () => ({ tickets: [t], openCount: 0 }),
      }),
    );
    expect(JSON.parse(out.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } },
    });
  });
});

describe("install", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-claude-perm-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const env = (): AdapterEnv => ({
    home: dir,
    platform: "linux",
    cwd: dir,
    exec: async () => ({ code: 0, stdout: "2.1.0 (Claude Code)\n" }),
    conveno: { command: ["conveno"] },
    env: {},
  });

  it("leaves the hook out of the default plan", async () => {
    expect(HOOK_EVENTS).not.toContain("PermissionRequest");
    const hooks = (await claudeAdapter.plan(env())).find((c) => c.component === "hooks");
    expect(hooks?.after).not.toContain("PermissionRequest");
    expect(await claudeAdapter.permissionHookInstalled?.(env())).toBe(false);
  });

  it("adds a PermissionRequest hook with a long timeout when asked, and removes it again", async () => {
    const changes = await claudeAdapter.plan({ ...env(), permissionRelay: true });
    const hooks = changes.find((c) => c.component === "hooks");
    const settings = JSON.parse(hooks?.after ?? "{}");
    expect(settings.hooks.PermissionRequest[0].hooks[0]).toEqual({
      type: "command",
      command: "conveno hook claude PermissionRequest",
      timeout: PERMISSION_TIMEOUT_SECONDS,
    });
    expect(settings.hooks.SessionStart[0].hooks[0].timeout).toBeLessThan(
      PERMISSION_TIMEOUT_SECONDS,
    );
    expect(hooks?.description).toContain("experimental");

    const path = join(dir, ".claude", "settings.json");
    await mkdir(join(dir, ".claude"), { recursive: true });
    await writeFile(path, hooks?.after ?? "");
    expect(await claudeAdapter.permissionHookInstalled?.(env())).toBe(true);
    const gone = (await claudeAdapter.uninstallPlan(env())).find((c) => c.component === "hooks");
    expect(gone?.after).not.toContain("PermissionRequest");
  });
});
