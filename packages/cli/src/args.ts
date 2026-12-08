import { parseArgs } from "node:util";
import type { Ctx } from "./ctx.js";
import { closest, cmd, fail } from "./fmt.js";

interface FlagSpec {
  type: "boolean" | "string";
  short?: string;
  /** Shown in help, e.g. `<list>`. */
  value?: string;
  help: string;
  /** Left out of `--help` and of the "Did you mean" list; still parses. */
  hidden?: boolean;
}

export interface CommandSpec {
  name: string;
  usage: string;
  summary: string;
  flags: Record<string, FlagSpec>;
  /** Extra lines under the options in `conveno <command> --help`. */
  notes?: string[];
  /** Positional arguments are allowed (daemon, hook). */
  positionals?: boolean;
  /** Left out of `conveno --help`; still works and has its own --help. */
  hidden?: boolean;
}

const YES: FlagSpec = { type: "boolean", short: "y", help: "Apply without asking" };

const SETUP_FLAGS: Record<string, FlagSpec> = {
  yes: YES,
  "dry-run": { type: "boolean", help: "Show the changes and write nothing" },
  cli: {
    type: "string",
    value: "<list>",
    help: "Only these AI tools, separated by commas or spaces, such as claude,codex",
  },
  accept: {
    type: "string",
    value: "<ids>",
    help: "Say yes to these extras without asking, such as codex-trust-hooks",
  },
  "acp-adapters": {
    type: "boolean",
    help: "Let helpers fetch the Codex and Claude adapters with npx, without asking",
  },
  "no-acp-adapters": {
    type: "boolean",
    help: "Do not let helpers fetch adapters; print how to install them",
  },
};

export const COMMANDS: CommandSpec[] = [
  {
    name: "setup",
    usage:
      "conveno setup [--yes] [--dry-run] [--cli <list>] [--lead <cli>] [--helper-access <level>]",
    summary: "Connect Conveno to your AI tools",
    flags: {
      ...SETUP_FLAGS,
      lead: {
        type: "string",
        value: "<cli>",
        help: "The AI tool that should lead when it starts, such as claude",
      },
      "helper-access": {
        type: "string",
        value: "<research|read|edit|full>",
        help: "What background helpers may do: research, read, edit or full (the default)",
      },
      // The old name of --helper-access.
      "worker-access": {
        type: "string",
        value: "<research|read|edit|full>",
        help: "The old name of --helper-access",
        hidden: true,
      },
    },
    notes: [
      "In a terminal, setup walks you through it and sets everything up when the steps are done. Details in the walk-through lists the files it changed.",
      "With --yes, or without a terminal, there is no walk-through: setup shows every file it will change with a diff, then applies it. --dry-run shows the files and changes nothing.",
      "Without a terminal it needs --yes, and exits 2 without it.",
      "Approving Conveno inside Codex is asked as yes/no, default yes. Extras default no. --yes takes the defaults; --accept <ids> says yes to only those.",
      "Setup also lets helpers fetch the small add-ons Claude Code and Codex need (npx). --no-acp-adapters turns that off.",
      "Undo any time with conveno uninstall.",
    ],
  },
  {
    name: "init",
    usage: "conveno init [--yes] [--dry-run] [--cli <list>] [--acp-adapters | --no-acp-adapters]",
    summary: "Set up every supported AI tool that is installed",
    flags: SETUP_FLAGS,
    notes: [
      "init is the older name for setup. It shows every file it will change, with a diff, and asks first.",
      "Without a terminal it needs --yes, and exits 2 without it.",
      "Approving Conveno inside Codex is asked as yes/no, default yes. Other optional setups default no. --yes takes the defaults; --accept <ids> says yes to only those.",
      "When Codex or Claude Code is installed without its ACP adapter, init asks once whether npx may fetch it (third-party npm packages, pinned versions). The answer is kept; the two adapter flags change it.",
    ],
    hidden: true,
  },
  {
    name: "uninstall",
    usage: "conveno uninstall [--yes]",
    summary: "Remove Conveno from your AI tools",
    flags: { yes: { type: "boolean", short: "y", help: "Go ahead without asking" } },
    notes: [
      "Stops Conveno's background service first, then puts your AI tools back the way they were.",
      "Files that are still as setup left them are restored exactly.",
      "Files you or the AI tool changed since lose only Conveno's own entries.",
    ],
  },
  {
    name: "status",
    usage: "conveno status",
    summary: "See which AI sessions are running",
    flags: {},
  },
  {
    name: "send",
    usage: "conveno send <to> <text...> [--urgent]",
    summary: "Send a message to a running session",
    flags: { urgent: { type: "boolean", help: "Mark the message urgent" } },
    notes: [
      "<to> is a session name or id, lead, or computer:name for a session on another computer.",
      "Give - as the text to read it from standard input.",
      "The session sees the message as coming from you.",
    ],
    positionals: true,
  },
  {
    name: "rename",
    usage: "conveno rename <session> <new-name>",
    summary: "Give an online session a new name",
    flags: {},
    notes: ["<session> is a name or id. Names use lowercase letters, digits and . _ @ -."],
    positionals: true,
    hidden: true,
  },
  {
    name: "lead",
    usage: "conveno lead <session> | conveno lead --clear",
    summary: "Make a session the lead, or clear the lead",
    flags: { clear: { type: "boolean", help: "Make no session the lead" } },
    notes: [
      "The lead gets the messages sent to lead.",
      "<session> is a name or id. The old lead is told.",
      "--clear leaves no lead.",
    ],
    positionals: true,
    hidden: true,
  },
  {
    name: "spawn",
    usage: "conveno spawn <cli> [options]",
    summary: "Start a helper session of any CLI",
    flags: {
      cwd: { type: "string", value: "<dir>", help: "Folder to work in (default: the current one)" },
      name: { type: "string", value: "<name>", help: "Session name (default: the usual one)" },
      task: { type: "string", value: "<text>", help: "The first task" },
      "task-file": { type: "string", value: "<path>", help: "Read the first task from a file" },
      window: {
        type: "boolean",
        help: "Open the CLI in a terminal window you can watch, instead of the background",
      },
      access: {
        type: "string",
        value: "<research|read|edit|full>",
        help: "Background: what the helper may do without asking (default: your setting, full unless changed)",
      },
      model: {
        type: "string",
        value: "<name>",
        help: "The CLI's own model name (default: your setting for that CLI, else the CLI's default)",
      },
      effort: {
        type: "string",
        value: "<name>",
        help: "The CLI's own effort name (default: your setting for that CLI, else the CLI's default)",
      },
      yes: { type: "boolean", short: "y", help: "Start without asking" },
    },
    notes: [
      "--model and --effort pick the model and effort by the CLI's own names. A name the CLI does not offer",
      "leaves its default. In a window they become the CLI's launch flags; OpenCode has no effort flag.",
      "--access sets what a background helper may do without asking: read (look only), edit (also",
      "change files and fetch pages) or full (everything). Without it, your setting applies; full unless changed.",
      "By default the helper runs in the background and stays alive. Each message sent to",
      "it becomes its next prompt: right away when it is idle, else when its turn ends.",
      "--window opens the real CLI in a new terminal instead, so you can watch it and take over.",
      "In the background, tool calls the preset does not cover are asked of the person, on Conveno's screen,",
      'and denied if nobody answers in time. The "Let the lead answer too" setting lets the lead session answer as well.',
      "Conveno's own tools, such as send, are always allowed.",
      "claude and codex need a small add-on, which setup lets Conveno fetch with npx. End a helper with conveno stop.",
      "Waits until the session registers, then prints its name.",
      "Without a terminal of your own it needs --yes, and exits 2 without it.",
      "At most 8 spawned sessions run at once; CONVENO_SPAWN_MAX changes that.",
    ],
    positionals: true,
    hidden: true,
  },
  {
    name: "stop",
    usage: "conveno stop <helper>",
    summary: "Stop a background helper",
    flags: {},
    notes: [
      "A background helper cancels its current turn, stops its CLI and tells the session that spawned it.",
      "A helper in a terminal window is yours to close.",
    ],
    positionals: true,
    hidden: true,
  },
  {
    name: "devices",
    usage: "conveno devices [pair|join|revoke|rename|accept|reset]",
    summary: "Link your computers over the relay",
    flags: {
      yes: { type: "boolean", short: "y", help: "Revoke, accept or reset without asking" },
    },
    notes: [
      "conveno devices lists your computers. revoke takes a computer name or id, rename a new name.",
      "pair runs on a computer you already use, join on the new one, at the same time.",
      "Each computer shows a code of two groups of four digits. Type the code from the other screen on each computer.",
      "revoke removes a computer for good: it can no longer read or send for your sessions.",
      "accept <head> ends a computer list conflict by taking the relay's list with that head.",
      "reset forgets this computer's list after you reset your computers on the account page.",
      "Needs a Conveno login on both computers. Free links 2 computers, Pro links as many as you like.",
    ],
    positionals: true,
    hidden: true,
  },
  {
    name: "relay",
    usage: "conveno relay status",
    summary: "Show the relay connection",
    flags: {},
    positionals: true,
    hidden: true,
  },
  {
    name: "doctor",
    usage: "conveno doctor [--cli <list>]",
    summary: "Check each CLI and the daemon",
    flags: {
      cli: {
        type: "string",
        value: "<list>",
        help: "Only these AI tools, separated by commas or spaces, such as claude,codex",
      },
    },
    hidden: true,
  },
  {
    name: "login",
    usage: "conveno login [--no-browser]",
    summary: "Sign in to your Conveno account",
    flags: { "no-browser": { type: "boolean", help: "Print the sign-in link, do not open it" } },
    notes: [
      "login shows a code and a link. Approve the code in your browser and the terminal signs in.",
      "The account links your computers and holds the plan. Everything on this computer works without one.",
      "The tokens are kept in the data dir, in account.json, readable by you only.",
    ],
    hidden: true,
  },
  {
    name: "logout",
    usage: "conveno logout",
    summary: "Sign out and delete the saved tokens",
    flags: {},
    hidden: true,
  },
  {
    name: "account",
    usage: "conveno account",
    summary: "Show your plan and trial",
    flags: {},
    hidden: true,
  },
  {
    name: "daemon",
    usage: "conveno daemon start|stop|status",
    summary: "Manage the background daemon",
    flags: {},
    positionals: true,
    hidden: true,
  },
  {
    name: "mcp",
    usage: "conveno mcp --cli <cli>",
    summary: "MCP server on stdio (CLIs launch this)",
    flags: {
      cli: { type: "string", value: "<cli>", help: "The CLI that starts it, such as claude" },
    },
    hidden: true,
  },
  {
    name: "hook",
    usage: "conveno hook <cli> <event>",
    summary: "Hook entry (CLIs launch this)",
    flags: {},
    positionals: true,
    hidden: true,
  },
];

/**
 * Commands that stay hidden from the app's menus but are listed in `conveno --help` under "For
 * scripts and technical users". The rest of the hidden ones (mcp, hook, init) are for tools.
 */
export const TECHNICAL_COMMANDS = [
  "rename",
  "lead",
  "spawn",
  "stop",
  "devices",
  "relay",
  "doctor",
  "login",
  "logout",
  "account",
  "daemon",
] as const;

export const COMMAND_NAMES = COMMANDS.filter((c) => !c.hidden).map((c) => c.name);
/** Every command that works, shown in help or not. Used for "Did you mean". */
export const ALL_COMMAND_NAMES = COMMANDS.map((c) => c.name);

/** `conveno <command> --help`. */
export function commandHelp(ctx: Ctx, spec: CommandSpec): string {
  const t = ctx.theme;
  const lines = [spec.summary, "", `Usage: ${spec.usage}`];
  const flags = Object.entries(spec.flags).filter(([, f]) => !f.hidden);
  if (flags.length > 0) {
    lines.push("", "Options:");
    const rows = flags.map(([name, f]) => {
      const left = `${f.short ? `-${f.short}, ` : ""}--${name}${f.value ? ` ${f.value}` : ""}`;
      return [left, f.help] as const;
    });
    const width = Math.max(...rows.map(([l]) => l.length)) + 2;
    for (const [l, h] of rows) lines.push(`  ${t.bold(l.padEnd(width))}${h}`);
  }
  if (spec.notes?.length) lines.push("", ...spec.notes);
  return `${lines.join("\n")}\n`;
}

export type Parsed = {
  values: Record<string, string | boolean | undefined>;
  positionals: string[];
};

/**
 * Parse a command's arguments. Unknown flags and stray words are usage errors (exit 2) with a
 * "Did you mean" when a known flag is within two edits. Returns the exit code on failure.
 */
export function parseFlags(ctx: Ctx, spec: CommandSpec, argv: string[]): Parsed | number {
  const options: Record<string, { type: "boolean" | "string"; short?: string }> = {};
  for (const [name, f] of Object.entries(spec.flags)) {
    options[name] = { type: f.type, ...(f.short ? { short: f.short } : {}) };
  }
  try {
    const r = parseArgs({
      args: argv,
      options,
      allowPositionals: spec.positionals === true,
      strict: true,
    });
    const values = r.values as Parsed["values"];
    // The old name of --helper-access still works.
    if (values["worker-access"] !== undefined) {
      values["helper-access"] ??= values["worker-access"];
      delete values["worker-access"];
    }
    return { values, positionals: r.positionals };
  } catch (e) {
    const t = ctx.theme;
    const code = (e as NodeJS.ErrnoException).code;
    const message = e instanceof Error ? e.message : "";
    const unknown = /Unknown option '(-{1,2}[^']+)'/.exec(message)?.[1];
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && unknown) {
      const suggestion = closest(
        unknown.replace(/^-+/, ""),
        Object.entries(spec.flags)
          .filter(([, f]) => !f.hidden)
          .map(([n]) => n),
      );
      return fail(ctx, {
        what: `Unknown option ${unknown} for conveno ${spec.name}`,
        fix: `Run ${cmd(t, `conveno ${spec.name} --help`)} to see the options.`,
        ...(suggestion ? { didYouMean: `Did you mean --${suggestion}?` } : {}),
        exit: 2,
        ref: "e_usage",
      });
    }
    if (code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
      return fail(ctx, {
        what: `A conveno ${spec.name} option is missing its value`,
        detail: [message.split("\n")[0] ?? message],
        fix: `Run ${cmd(t, `conveno ${spec.name} --help`)} to see the options.`,
        exit: 2,
        ref: "e_usage",
      });
    }
    const stray = /argument '([^']+)'/.exec(message)?.[1];
    return fail(ctx, {
      what: stray
        ? `Unexpected argument "${stray}" for conveno ${spec.name}`
        : `Could not read the arguments for conveno ${spec.name}`,
      fix: `Run ${cmd(t, `conveno ${spec.name} --help`)} to see the options.`,
      exit: 2,
      ref: "e_usage",
    });
  }
}
