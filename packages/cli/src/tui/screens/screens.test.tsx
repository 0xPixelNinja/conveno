import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink-testing-library";
import { describe, expect, it, vi } from "vitest";
import type { AppActions, AppState, ScreenProps } from "../contract.js";
import { pressUntil } from "../test-helpers.js";
import DevicesScreen, { accountLine, machinesOf } from "./devices.js";
import NewScreen, { completeDir, spawnCommand, suggestName } from "./new.js";
import SetupScreen, { idsFor } from "./setup.js";

const DOWN = "\u001B[B";
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function props(
  over: Partial<AppState> = {},
  actions: Partial<AppActions> = {},
  extra: Partial<ScreenProps> = {},
) {
  const calls = { toast: [] as string[], go: [] as unknown[][], keys: [] as unknown[] };
  const p: ScreenProps = {
    state: {
      connection: "ready",
      sessions: [],
      ...over,
    },
    actions: {
      refreshSetup: async () => undefined,
      applyFix: async () => undefined,
      getExtras: async () => ({ helpers: true }),
      setHelpers: async () => undefined,
      planFix: async (id: string) => ({
        files: [
          {
            path: "~/.codex/config.toml",
            isNew: false,
            deleted: false,
            summary: `Plan for ${id}`,
            lines: ["@@ -1,1 +1,2 @@", "+[mcp_servers.conveno]"],
          },
        ],
      }),
      ...actions,
    } as AppActions,
    layout: "normal",
    rows: 30,
    columns: 100,
    active: true,
    setKeys: (k) => calls.keys.push(k),
    setCommands: () => undefined,
    go: (...a) => calls.go.push(a),
    toast: (t) => calls.toast.push(t),
    setTyping: () => undefined,
    claimKeys: () => undefined,
    ...extra,
  };
  return { p, calls };
}

const setup = {
  clis: [
    { cli: "claude", label: "Claude Code", version: "2.1.0", status: "ready" as const },
    { cli: "codex", label: "Codex", status: "needs-update" as const, note: "press ⏎ to fix" },
    { cli: "opencode", label: "OpenCode", status: "ready" as const },
    {
      cli: "cursor",
      label: "Cursor CLI",
      status: "not-installed" as const,
      note: "install it, then press g",
    },
  ],
  health: [
    { level: "ok" as const, text: "Conveno is running" },
    { level: "warn" as const, text: "Codex needs an update", fixId: "init:codex" },
  ],
};

describe("new screen helpers", () => {
  it("names a worker after its CLI and folder", () => {
    expect(suggestName("codex", "~/code/My API/")).toBe("codex-my-api");
    expect(suggestName("codex", "~")).toBe("codex-home");
  });

  it("writes the matching spawn command", () => {
    expect(
      spawnCommand({
        cli: "codex",
        folder: "~/api",
        window: false,
        name: "codex-api",
        task: "fix it",
      }),
    ).toEqual(["conveno spawn codex --cwd ~/api --name codex-api --task 'fix it'"]);
    expect(
      spawnCommand({ cli: "claude", folder: "~/a", window: true, name: "c", task: "" })[0],
    ).toBe("conveno spawn claude --cwd ~/a --name c --window");
  });

  it("completes folders", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "conveno-tui-")));
    mkdirSync(join(root, "alpha-one"));
    mkdirSync(join(root, "alpha-two"));
    mkdirSync(join(root, "beta"));
    expect(completeDir(`${root}/be`, "/h", root)).toBe(`${root}/beta/`);
    expect(completeDir(`${root}/al`, "/h", root)).toBe(`${root}/alpha-`);
    expect(completeDir(`${root}/zz`, "/h", root)).toBe(`${root}/zz`);
  });
});

describe("new screen", () => {
  it("is one form, and starts a worker in the background", async () => {
    const spawn = vi.fn(async () => ({ sessionId: "s1" }));
    const { p, calls } = props({ setup }, { spawn });
    const r = render(<NewScreen {...p} layout="wide" />);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Claude Code"));
    const out = r.lastFrame() ?? "";
    expect(out).not.toContain("Cursor CLI");
    expect(out).not.toContain("Always on");
    expect(out).not.toContain("One task");
    expect(out).toContain("in a window");
    expect(out).toContain("AFTER YOU PRESS");
    expect(out).toContain("conveno spawn claude");

    // CLI: down to Codex, then Tab to the folder, down to the name, Tab to the task.
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("(*) Codex"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("> FOLDER"));
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("> NAME"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("> TASK"));
    await pressUntil(r.stdin, "fix the build", () =>
      expect(r.lastFrame()).toContain("fix the build"),
    );
    r.stdin.write("\r");
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    const arg = (spawn.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(arg).toMatchObject({ cli: "codex", window: false, prompt: "fix the build" });
    expect(arg).not.toHaveProperty("mode");
    expect(String(arg.name)).toMatch(/^codex-/);
    await vi.waitFor(() => expect(calls.go).toEqual([["sessions", "s1"]]));
    r.unmount();
  });

  it("opens a window when the box is ticked", async () => {
    const spawn = vi.fn(async () => ({}));
    const { p } = props(
      { setup: { clis: [{ cli: "claude", label: "Claude Code", status: "ready" }], health: [] } },
      { spawn },
    );
    const r = render(<NewScreen {...p} />);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ ] in a window"));
    // Tab in the folder box completes the path, so arrow down leaves it.
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("> FOLDER"));
    await pressUntil(r.stdin, DOWN, () => expect(r.lastFrame()).toContain("> NAME"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("> TASK"));
    await pressUntil(r.stdin, "\t", () => expect(r.lastFrame()).toContain("> WHERE"));
    await pressUntil(r.stdin, " ", () => expect(r.lastFrame()).toContain("[x] in a window"));
    r.stdin.write("\r");
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
    expect(spawn.mock.calls[0]).toMatchObject([{ window: true }]);
    r.unmount();
  });
});

describe("setup screen", () => {
  it("lists the CLIs in plain words and the checkup", async () => {
    const { p } = props({ setup });
    const r = render(<SetupScreen {...p} />);
    await wait();
    const out = r.lastFrame() ?? "";
    expect(out).toContain("needs update");
    expect(out).toContain("not installed");
    expect(out).toContain("Codex needs an update");
    expect(out).not.toContain("risky");
    expect(out).not.toContain("desktop");
    expect(out).toContain("Click and scroll with the mouse");
    expect(out).toContain("[x] Get the Claude and Codex helpers when needed");
    expect(out).toContain("We back up each file first");
    r.unmount();
  });

  it("shows the changes, asks once, then applies", async () => {
    const applyFix = vi.fn(async () => undefined);
    const refreshSetup = vi.fn(async () => undefined);
    const { p, calls } = props({ setup }, { applyFix, refreshSetup });
    const r = render(<SetupScreen {...p} />);
    await wait();
    r.stdin.write("\u001B[B"); // Codex
    await wait();
    r.stdin.write("\r");
    await wait(60);
    const out = r.lastFrame() ?? "";
    expect(out).toContain("~/.codex/config.toml");
    expect(out).toContain("+[mcp_servers.conveno]");
    expect(out).toContain("Apply? y/n");
    expect(applyFix).not.toHaveBeenCalled();
    r.stdin.write("y");
    await wait(60);
    expect(applyFix).toHaveBeenCalledWith("init:codex");
    expect(calls.toast.join(" ")).toContain("Done");
    r.unmount();
  });

  it("asks the optional question, off by default, and passes the answer on apply", async () => {
    const question = "Turn on the extra part?";
    const applyFix = vi.fn(async () => undefined);
    const planFix = vi.fn(async (id: string) => ({
      files: [
        {
          path: "~/x",
          isNew: true,
          deleted: false,
          summary: id.includes("extra-id") ? "With extra" : "Base only",
          lines: [],
        },
      ],
      options: [{ cli: "codex", id: "extra-id", question }],
    }));
    const { p } = props({ setup }, { applyFix, planFix });
    const r = render(<SetupScreen {...p} />);
    await wait();
    r.stdin.write("\u001B[B");
    await wait();
    r.stdin.write("\r");
    await wait(60);
    expect(r.lastFrame()).toContain(`[ ] 1  ${question}`);
    expect(r.lastFrame()).toContain("Base only");
    r.stdin.write("1");
    await wait(60);
    expect(planFix).toHaveBeenLastCalledWith("init:codex:extra-id");
    expect(r.lastFrame()).toContain(`[x] 1  ${question}`);
    expect(r.lastFrame()).toContain("With extra");
    r.stdin.write("y");
    await wait(60);
    expect(applyFix).toHaveBeenCalledWith("init:codex:extra-id");
    r.unmount();
  });

  it("applies without the option when it is left unticked", async () => {
    const applyFix = vi.fn(async () => undefined);
    const planFix = vi.fn(async () => ({
      files: [{ path: "~/x", isNew: true, deleted: false, summary: "Base", lines: [] }],
      options: [{ cli: "codex", id: "extra-id", question: "Q?" }],
    }));
    const { p } = props({ setup }, { applyFix, planFix });
    const r = render(<SetupScreen {...p} />);
    await wait();
    r.stdin.write("\u001B[B");
    await wait();
    r.stdin.write("\r");
    await wait(60);
    r.stdin.write("y");
    await wait(60);
    expect(applyFix).toHaveBeenCalledWith("init:codex");
    r.unmount();
  });

  it("n closes without changing anything", async () => {
    const applyFix = vi.fn(async () => undefined);
    const { p } = props({ setup }, { applyFix });
    const r = render(<SetupScreen {...p} />);
    await wait();
    r.stdin.write("\u001B[B");
    await wait();
    r.stdin.write("\r");
    await wait(60);
    r.stdin.write("n");
    await wait();
    expect(applyFix).not.toHaveBeenCalled();
    expect(r.lastFrame()).toContain("YOUR CLIS");
    r.unmount();
  });

  it("uninstall goes through the same review", async () => {
    const { p } = props({ setup });
    const r = render(<SetupScreen {...p} />);
    await wait();
    r.stdin.write("u");
    await wait(60);
    expect(r.lastFrame()).toContain("Remove Conveno from Claude Code");
    r.unmount();
  });

  it("picks the rows to fix, and skips ones that cannot be", () => {
    expect(idsFor(setup.clis, new Set(["codex", "cursor"]), "claude")).toEqual({
      ids: ["init:codex"],
      skipped: undefined,
    });
    expect(idsFor(setup.clis, new Set(), "cursor").skipped).toContain("Install Cursor CLI first");
  });
});

describe("devices screen", () => {
  const devices = {
    devices: [
      {
        deviceId: "d2",
        name: "laptop",
        fingerprint: "f",
        self: false,
        online: false,
        sessions: 2,
        addedAt: "2026-11-01T00:00:00Z",
      },
      { deviceId: "d1", name: "desktop", fingerprint: "g", self: true, online: true, sessions: 0 },
    ],
    revoked: [],
  } as never;
  const relay = {
    state: "connected",
    relayUrl: "x",
    device: { deviceId: "d1", name: "desktop", fingerprint: "g" },
    peers: [],
  } as never;

  it("lists this machine first, with the privacy line", async () => {
    const { p } = props({
      devices,
      relay,
      account: { signedIn: true, plan: "pro", trialDaysLeft: 12 },
    });
    const r = render(<DevicesScreen {...p} />);
    await wait();
    const out = r.lastFrame() ?? "";
    expect(out.indexOf("desktop")).toBeLessThan(out.indexOf("laptop"));
    expect(out).toContain("Pro trial, 12 days left (u to manage)");
    expect(out).toContain("Never what's inside.");
    expect(out).toContain("Lost a machine? r removes it.");
    r.unmount();
  });

  it("has a header row, and the side panel sits next to the table on a wide terminal", async () => {
    const { p } = props(
      { devices, relay, account: { signedIn: true, plan: "pro" } },
      {},
      { layout: "wide", columns: 250, rows: 40 },
    );
    const r = render(<DevicesScreen {...p} />);
    await wait();
    const out = r.lastFrame() ?? "";
    const head = out.split("\n").find((l) => l.includes("SESSIONS")) ?? "";
    for (const w of ["MACHINE", "STATUS", "ADDED", "SESSIONS"]) expect(head).toContain(w);
    expect(out).toMatch(/laptop +offline +added/);
    // The panel starts right after the capped table, not at the far right.
    expect(out.indexOf("ADD A MACHINE") % 250).toBeLessThan(130);
    r.unmount();
  });

  it("removes a machine after asking", async () => {
    const revokeDevice = vi.fn(async () => undefined);
    const { p } = props(
      { devices, relay, account: { signedIn: true, plan: "pro" } },
      { revokeDevice },
    );
    const r = render(<DevicesScreen {...p} />);
    await wait();
    r.stdin.write("\u001B[B"); // laptop
    await wait();
    r.stdin.write("r");
    await wait();
    expect(r.lastFrame()).toContain("Remove laptop?");
    r.stdin.write("y");
    await wait(60);
    expect(revokeDevice).toHaveBeenCalledWith("d2");
    r.unmount();
  });

  it("will not remove this machine", async () => {
    const revokeDevice = vi.fn(async () => undefined);
    const { p, calls } = props({ devices, relay, account: { signedIn: true } }, { revokeDevice });
    const r = render(<DevicesScreen {...p} />);
    await wait();
    r.stdin.write("r");
    await wait();
    expect(revokeDevice).not.toHaveBeenCalled();
    expect(calls.toast.join(" ")).toContain("this machine");
    r.unmount();
  });

  it("pairs: shows the code, takes the other machine's code, then says linked", async () => {
    const confirmPair = vi.fn(async () => undefined);
    const pair = vi.fn(async () => ({
      words: ["1234", "5678"],
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    const { p, calls } = props({ devices, relay, account: { signedIn: true, plan: "pro" } }, {
      pair,
      confirmPair,
      pairStatus: async () => undefined,
      cancelPair: async () => undefined,
    } as never);
    const r = render(<DevicesScreen {...p} />);
    await wait();
    await pressUntil(r.stdin, "p", () => expect(r.lastFrame() ?? "").toContain("1234"));
    const out = r.lastFrame() ?? "";
    expect(out).toContain("5678");
    expect(out).toContain("Esc and nothing gets linked");
    await pressUntil(r.stdin, "9999 0000", () =>
      expect(r.lastFrame() ?? "").toContain("9999 0000"),
    );
    r.stdin.write("\r");
    await vi.waitFor(() => expect(confirmPair).toHaveBeenCalledWith("9999 0000"));
    expect(calls.toast).toEqual([]);
    r.unmount();
  });

  it("pitches Pro when signed out", async () => {
    const { p } = props({ account: { signedIn: false } });
    const r = render(<DevicesScreen {...p} />);
    await wait();
    const out = r.lastFrame() ?? "";
    expect(out).toContain("Pro links your machines");
    expect(out).toContain("Press u to sign in.");
    r.unmount();
  });

  it("pure helpers", () => {
    expect(accountLine({ signedIn: true, plan: "pro", trialDaysLeft: 1 })).toBe(
      "Signed in · Pro trial, 1 day left (u to manage)",
    );
    expect(accountLine(undefined)).toBe("Not signed in");
    expect(machinesOf({ devices: undefined, relay }).map((d) => d.name)).toEqual(["desktop"]);
  });
});
