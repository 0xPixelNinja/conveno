import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterEnv, HookContext } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import codexAdapter from "./index.js";
import {
  callFromInput,
  PERMISSION_TIMEOUT_SECONDS,
  patchPaths,
  permissionHook,
} from "./permissions.js";

describe("callFromInput", () => {
  it("reads a shell request", () => {
    expect(
      callFromInput({
        hook_event_name: "PermissionRequest",
        tool_name: "Bash",
        tool_input: { command: "pnpm test", description: "Run the tests" },
        cwd: "/r",
      }),
    ).toEqual({ tool: "Bash", command: "pnpm test", description: "Run the tests", cwd: "/r" });
  });

  it("takes the files of an apply_patch from the patch, not the patch as a command", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: src/a.ts",
      "@@",
      "-a",
      "+b",
      "*** Add File: docs/new.md",
      "+x",
      "*** Delete File: old.txt",
      "*** Update File: m.ts",
      "*** Move to: moved/m.ts",
      "*** End Patch",
    ].join("\n");
    expect(patchPaths(patch)).toEqual(["src/a.ts", "docs/new.md", "old.txt", "m.ts", "moved/m.ts"]);
    const call = callFromInput({
      tool_name: "apply_patch",
      tool_input: { command: patch },
      cwd: "/r",
    });
    expect(call).toEqual({
      tool: "apply_patch",
      paths: ["src/a.ts", "docs/new.md", "old.txt", "m.ts", "moved/m.ts"],
      cwd: "/r",
    });
    expect(call?.command).toBeUndefined();
  });

  it("returns null for input that is not a tool request", () => {
    expect(callFromInput({})).toBeNull();
    expect(callFromInput(7)).toBeNull();
  });
});

describe("permissionHook", () => {
  const ctx = (client: Record<string, unknown>): HookContext => ({
    hostPid: 1,
    client: client as never,
  });

  it("prints nothing when the relay does not decide, so Codex asks as usual", async () => {
    const out = await permissionHook(
      { tool_name: "Bash", tool_input: { command: "ls" } },
      ctx({
        "session.byHost": async () => ({ session: null }),
      }),
    );
    expect(out).toEqual({ stdout: "", exitCode: 0 });
  });

  it("prints a deny that Codex reads, with no fields it rejects", async () => {
    const t = { id: "T", status: "answered", answer: "deny", answeredBy: "human" };
    const out = await permissionHook(
      { tool_name: "Bash", tool_input: { command: "ls" } },
      ctx({
        "session.byHost": async () => ({ session: { id: "x" } }),
        "permission.request": async () => ({ relay: true, ticket: { ...t, status: "open" } }),
        "ticket.list": async () => ({ tickets: [t], openCount: 0 }),
      }),
    );
    const parsed = JSON.parse(out.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
    expect(parsed.hookSpecificOutput.decision.behavior).toBe("deny");
    expect(out.stdout).not.toMatch(/updatedInput|updatedPermissions|interrupt/);
  });
});

describe("install", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "conveno-codex-perm-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const env = (): AdapterEnv => ({
    home: dir,
    platform: "linux",
    cwd: dir,
    exec: async () => ({ code: 0, stdout: "codex-cli 0.5.0\n" }),
    conveno: { command: ["conveno"] },
    env: {},
  });

  it("leaves the hook out of the default plan", async () => {
    const hooks = (await codexAdapter.plan(env())).find((c) => c.component === "hooks");
    expect(hooks?.after).not.toContain("PermissionRequest");
    expect(await codexAdapter.permissionHookInstalled?.(env())).toBe(false);
  });

  it("adds a PermissionRequest hook with a long timeout when asked, and removes it again", async () => {
    const hooks = (await codexAdapter.plan({ ...env(), permissionRelay: true })).find(
      (c) => c.component === "hooks",
    );
    const doc = JSON.parse(hooks?.after ?? "{}");
    expect(doc.hooks.PermissionRequest[0].hooks[0]).toEqual({
      type: "command",
      command: "conveno hook codex PermissionRequest",
      timeout: PERMISSION_TIMEOUT_SECONDS,
    });
    expect(hooks?.description).toContain("experimental");

    const path = join(dir, ".codex", "hooks.json");
    await mkdir(join(dir, ".codex"), { recursive: true });
    await writeFile(path, hooks?.after ?? "");
    expect(await codexAdapter.permissionHookInstalled?.(env())).toBe(true);
    const gone = (await codexAdapter.uninstallPlan(env())).find((c) => c.component === "hooks");
    expect(JSON.parse(gone?.after ?? "{}").hooks).toBeUndefined();
  });
});
