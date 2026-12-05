import { describe, expect, it } from "vitest";
import { appleScriptEscape, posixQuote, wtArg } from "./quote.js";
import { planTerminal, type TerminalInput, windowBlock } from "./terminal.js";

const runner = [
  "/usr/bin/node",
  "/opt/my tools/conveno/bin.js",
  "spawn-run",
  "/data/spawn/launch/w1.json",
];
const base = (over: Partial<TerminalInput>): TerminalInput => ({
  platform: "linux",
  env: {},
  cwd: "/home/u/proj dir",
  title: "claude@proj-1",
  runner,
  which: () => undefined,
  ...over,
});
const have =
  (...names: string[]) =>
  (n: string) =>
    names.includes(n) ? `/usr/bin/${n}` : undefined;

describe("quoting", () => {
  it("quotes for a POSIX shell", () => {
    expect(posixQuote("plain")).toBe("'plain'");
    expect(posixQuote("it's a $HOME `x`")).toBe("'it'\\''s a $HOME `x`'");
    expect(posixQuote("")).toBe("''");
  });

  it("escapes an AppleScript string", () => {
    expect(appleScriptEscape('a "b" \\c')).toBe('a \\"b\\" \\\\c');
  });

  it("escapes the semicolon wt would split on", () => {
    expect(wtArg("C:\\a;b")).toBe("C:\\a\\;b");
  });
});

describe("planTerminal on Linux", () => {
  it("uses a detached tmux window inside tmux", () => {
    const r = planTerminal(base({ env: { TMUX: "/tmp/tmux-1/default,1,0" }, which: have("tmux") }));
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan).toMatchObject({ file: "/usr/bin/tmux", wait: true, terminal: "tmux" });
    expect(r.plan.args.slice(0, 6)).toEqual([
      "new-window",
      "-d",
      "-c",
      "/home/u/proj dir",
      "-n",
      "claude@proj-1",
    ]);
    expect(r.plan.args[6]).toBe(
      "'/usr/bin/node' '/opt/my tools/conveno/bin.js' 'spawn-run' '/data/spawn/launch/w1.json'",
    );
  });

  it("falls to a graphical terminal when tmux is missing", () => {
    const r = planTerminal(base({ env: { TMUX: "x", DISPLAY: ":0" }, which: have("kitty") }));
    expect(r).toMatchObject({ ok: true, plan: { terminal: "kitty" } });
  });

  it.each([
    ["x-terminal-emulator", ["-e", ...runner]],
    [
      "gnome-terminal",
      ["--working-directory=/home/u/proj dir", "--title=claude@proj-1", "--", ...runner],
    ],
    ["konsole", ["--workdir", "/home/u/proj dir", "-e", ...runner]],
    ["kitty", ["--directory", "/home/u/proj dir", "--title", "claude@proj-1", ...runner]],
    ["wezterm", ["start", "--cwd", "/home/u/proj dir", "--", ...runner]],
    [
      "alacritty",
      ["--working-directory", "/home/u/proj dir", "--title", "claude@proj-1", "-e", ...runner],
    ],
    ["xterm", ["-T", "claude@proj-1", "-e", ...runner]],
  ])("builds the %s command", (name, args) => {
    const r = planTerminal(base({ env: { DISPLAY: ":0" }, which: have(name) }));
    expect(r).toMatchObject({ ok: true, plan: { file: `/usr/bin/${name}`, args, wait: false } });
  });

  it("tries the terminals in the documented order", () => {
    const r = planTerminal(
      base({
        env: { WAYLAND_DISPLAY: "wayland-0" },
        which: have("xterm", "konsole", "gnome-terminal"),
      }),
    );
    expect(r).toMatchObject({ ok: true, plan: { terminal: "gnome-terminal" } });
  });

  it("explains a missing display and suggests the background", () => {
    const r = planTerminal(base({ which: have("xterm") }));
    if (r.ok) throw new Error("expected an error");
    expect(r.message).toMatch(/no graphical display/);
    expect(r.message).toMatch(/background/);
  });

  it("explains a display with no terminal program", () => {
    const r = planTerminal(base({ env: { DISPLAY: ":0" } }));
    if (r.ok) throw new Error("expected an error");
    expect(r.message).toMatch(/No terminal program was found/);
    expect(r.message).toMatch(/background/);
  });
});

describe("planTerminal on macOS", () => {
  it("scripts Terminal.app with a quoted command", () => {
    const r = planTerminal(base({ platform: "darwin", which: have("osascript") }));
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan.file).toBe("/usr/bin/osascript");
    expect(r.plan.terminal).toBe("Terminal");
    expect(r.plan.args).toEqual([
      "-e",
      'tell application "Terminal"',
      "-e",
      "activate",
      "-e",
      `do script "exec '/usr/bin/node' '/opt/my tools/conveno/bin.js' 'spawn-run' '/data/spawn/launch/w1.json'"`,
      "-e",
      "end tell",
    ]);
  });

  it("uses iTerm2 when it is the current terminal", () => {
    const r = planTerminal(
      base({ platform: "darwin", env: { TERM_PROGRAM: "iTerm.app" }, which: have("osascript") }),
    );
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan.terminal).toBe("iTerm2");
    expect(r.plan.args.join("\n")).toContain("create window with default profile command");
  });

  it("escapes quotes in paths for AppleScript", () => {
    const r = planTerminal(
      base({ platform: "darwin", runner: ['/Users/o"x/node', "bin.js"], which: have("osascript") }),
    );
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan.args.join("\n")).toContain("'/Users/o\\\"x/node'");
  });
});

describe("windowBlock", () => {
  it("lets a Windows desktop session open windows", () => {
    expect(windowBlock("win32", { SESSIONNAME: "Console" })).toBeUndefined();
    expect(windowBlock("win32", { SESSIONNAME: "RDP-Tcp#1" })).toBeUndefined();
  });
  it("blocks Windows with no session name (service, session 0) or over SSH", () => {
    expect(windowBlock("win32", {})).toMatch(/No window can open/);
    expect(windowBlock("win32", { SESSIONNAME: "Console", SSH_CONNECTION: "1 2 3 4" })).toMatch(
      /remote/,
    );
  });
  it("blocks a Mac reached over SSH only", () => {
    expect(windowBlock("darwin", {})).toBeUndefined();
    expect(windowBlock("darwin", { SSH_TTY: "/dev/ttys001" })).toMatch(/remote/);
  });
  it("blocks Linux with no display unless inside tmux", () => {
    expect(windowBlock("linux", {})).toMatch(/no graphical display/);
    expect(windowBlock("linux", { DISPLAY: ":0" })).toBeUndefined();
    expect(windowBlock("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBeUndefined();
    expect(windowBlock("linux", { TMUX: "/tmp/tmux-1/default,1,0" })).toBeUndefined();
  });
  it("makes planTerminal refuse, with the way out", () => {
    const r = planTerminal(base({ platform: "win32", env: {} }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/background/);
  });
});

describe("planTerminal on Windows", () => {
  const win = (over: Partial<TerminalInput>): TerminalInput =>
    base({
      platform: "win32",
      cwd: "C:\\Users\\Ada Lovelace\\proj",
      runner: [
        "C:\\Program Files\\nodejs\\node.exe",
        "C:\\npm\\conveno\\bin.js",
        "spawn-run",
        "C:\\d\\w1.json",
      ],
      ...over,
      env: { SESSIONNAME: "Console", ...over.env },
    });
  const wt = (n: string) => (n === "wt.exe" ? "C:\\wt.exe" : undefined);

  it("opens a Windows Terminal tab in the current window", () => {
    const r = planTerminal(win({ which: wt }));
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan).toMatchObject({ file: "C:\\wt.exe", terminal: "Windows Terminal" });
    expect(r.plan.args).toEqual([
      "-w",
      "0",
      "new-tab",
      "--title",
      "claude@proj-1",
      "--startingDirectory",
      "C:\\Users\\Ada Lovelace\\proj",
      "--",
      "C:\\Program Files\\nodejs\\node.exe",
      "C:\\npm\\conveno\\bin.js",
      "spawn-run",
      "C:\\d\\w1.json",
    ]);
    expect(r.plan.windowsVerbatimArguments).toBeUndefined();
  });

  it("escapes semicolons in the folder for wt", () => {
    const r = planTerminal(win({ cwd: "C:\\a;b", which: wt }));
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan.args).toContain("C:\\a\\;b");
  });

  it("falls back to a new console through cmd start, with one quoted command line", () => {
    const r = planTerminal(win({ env: { ComSpec: "C:\\Windows\\System32\\cmd.exe" } }));
    if (!r.ok) throw new Error("expected a plan");
    expect(r.plan.file).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(r.plan.windowsVerbatimArguments).toBe(true);
    const [d, s, c, line] = r.plan.args;
    expect([d, s, c]).toEqual(["/d", "/s", "/c"]);
    expect(line).toMatch(/^"start "" \/D \^"C:\\Users\\Ada\^ Lovelace\\proj\^" /);
    expect(line).toContain('^"C:\\Program^ Files\\nodejs\\node.exe^"');
    expect(line?.endsWith('^"C:\\d\\w1.json^""')).toBe(true);
  });
});
