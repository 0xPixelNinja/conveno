import { type Env, escapeCmdArg } from "../win-spawn.js";
import { appleScriptEscape, posixQuote, wtArg } from "./quote.js";

/** A process to start so that a terminal window runs `runner`. */
export interface TerminalPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments?: true;
  /** Start in this directory (terminals that cannot be told a directory by flag). */
  cwd?: string;
  /** Which terminal, for messages. */
  terminal: string;
  /** Wait for the process and require exit code 0 (osascript, tmux), or start it and let go. */
  wait: boolean;
}

export interface TerminalInput {
  platform: string;
  env: Env;
  /** Working directory of the new session. */
  cwd: string;
  /** Window or tab title: the session name. */
  title: string;
  /** The command the terminal runs: node, the conveno script, `spawn-run`, the launch file. */
  runner: readonly string[];
  /** Absolute path of a program on PATH, or undefined. Injected so tests need no real terminals. */
  which(name: string): string | undefined;
}

export type TerminalResult = { ok: true; plan: TerminalPlan } | { ok: false; message: string };

const NO_TERMINAL_FIX =
  "Run the session in the background (drop --window), or start the CLI yourself.";

/** Linux terminals, in the order tried. Each says how to run a program in a directory. */
const LINUX_TERMINALS: readonly {
  name: string;
  build(cwd: string, title: string, run: readonly string[]): string[];
}[] = [
  { name: "x-terminal-emulator", build: (_c, _t, run) => ["-e", ...run] },
  {
    name: "gnome-terminal",
    build: (cwd, title, run) => [`--working-directory=${cwd}`, `--title=${title}`, "--", ...run],
  },
  { name: "konsole", build: (cwd, _t, run) => ["--workdir", cwd, "-e", ...run] },
  { name: "kitty", build: (cwd, title, run) => ["--directory", cwd, "--title", title, ...run] },
  { name: "wezterm", build: (cwd, _t, run) => ["start", "--cwd", cwd, "--", ...run] },
  {
    name: "alacritty",
    build: (cwd, title, run) => ["--working-directory", cwd, "--title", title, "-e", ...run],
  },
  { name: "xterm", build: (_c, title, run) => ["-T", title, "-e", ...run] },
];

const hasDisplay = (env: Env): boolean => Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);

function planLinux(i: TerminalInput): TerminalResult {
  if (i.env.TMUX) {
    const tmux = i.which("tmux");
    if (tmux) {
      // One shell-command string works on every tmux version; `-d` leaves the focus where it is.
      const line = i.runner.map(posixQuote).join(" ");
      return {
        ok: true,
        plan: {
          file: tmux,
          args: ["new-window", "-d", "-c", i.cwd, "-n", i.title, line],
          terminal: "tmux",
          wait: true,
        },
      };
    }
  }
  if (hasDisplay(i.env)) {
    for (const t of LINUX_TERMINALS) {
      const file = i.which(t.name);
      if (file) {
        return {
          ok: true,
          plan: {
            file,
            args: t.build(i.cwd, i.title, i.runner),
            cwd: i.cwd,
            terminal: t.name,
            wait: false,
          },
        };
      }
    }
  }
  return {
    ok: false,
    message: hasDisplay(i.env)
      ? `No terminal program was found (looked for tmux, ${LINUX_TERMINALS.map((t) => t.name).join(", ")}).`
      : "There is no graphical display and this is not inside tmux, so no terminal window can be opened.",
  };
}

function planMac(i: TerminalInput): TerminalResult {
  const osascript = i.which("osascript");
  if (!osascript)
    return { ok: false, message: "osascript was not found, so Terminal cannot be scripted." };
  // The shell line holds only paths. The task travels in the launch file.
  const line = `exec ${i.runner.map(posixQuote).join(" ")}`;
  const quoted = appleScriptEscape(line);
  const iterm = i.env.TERM_PROGRAM === "iTerm.app";
  const script = iterm
    ? [
        'tell application "iTerm"',
        "activate",
        `create window with default profile command "${quoted}"`,
        "end tell",
      ]
    : ['tell application "Terminal"', "activate", `do script "${quoted}"`, "end tell"];
  return {
    ok: true,
    plan: {
      file: osascript,
      args: script.flatMap((l) => ["-e", l]),
      terminal: iterm ? "iTerm2" : "Terminal",
      wait: true,
    },
  };
}

function planWindows(i: TerminalInput): TerminalResult {
  const wt = i.which("wt.exe") ?? i.which("wt");
  if (wt) {
    return {
      ok: true,
      plan: {
        file: wt,
        args: [
          "-w",
          "0",
          "new-tab",
          "--title",
          wtArg(i.title),
          "--startingDirectory",
          wtArg(i.cwd),
          "--",
          ...i.runner.map(wtArg),
        ],
        terminal: "Windows Terminal",
        wait: false,
      },
    };
  }
  // `start "" /D <dir> <program> <args>` opens a new console window running the program.
  const comSpec = i.env.ComSpec ?? i.env.COMSPEC ?? "cmd.exe";
  const line = ["start", '""', "/D", escapeCmdArg(i.cwd), ...i.runner.map(escapeCmdArg)].join(" ");
  return {
    ok: true,
    plan: {
      file: comSpec,
      args: ["/d", "/s", "/c", `"${line}"`],
      windowsVerbatimArguments: true,
      terminal: "a new console window",
      wait: false,
    },
  };
}

/**
 * Why no window can open at all here, or undefined when one may. Without a desktop to show it on
 * (a Windows service or SSH login, a Linux login with no display, a Mac reached over SSH) a window
 * would open where nobody can see it and the start would still look like it worked.
 */
export function windowBlock(platform: string, env: Env): string | undefined {
  const remote = Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
  if (platform === "win32") {
    if (remote || !env.SESSIONNAME) {
      return "No window can open here: this looks like a remote or background login with no desktop.";
    }
    return undefined;
  }
  if (platform === "darwin") {
    return remote
      ? "No window can open here: this looks like a remote login with no desktop."
      : undefined;
  }
  return hasDisplay(env) || env.TMUX
    ? undefined
    : "No window can open here: there is no graphical display and this is not inside tmux.";
}

/**
 * How to open a terminal that runs `runner`, for the platform. Pure: nothing is started and no
 * file is read; `which` and the environment are the only outside facts.
 */
export function planTerminal(input: TerminalInput): TerminalResult {
  const blocked = windowBlock(input.platform, input.env);
  if (blocked) return { ok: false, message: `${blocked} ${NO_TERMINAL_FIX}` };
  const r =
    input.platform === "win32"
      ? planWindows(input)
      : input.platform === "darwin"
        ? planMac(input)
        : planLinux(input);
  return r.ok ? r : { ok: false, message: `${r.message} ${NO_TERMINAL_FIX}` };
}
