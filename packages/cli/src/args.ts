import { parseArgs } from "node:util";
import type { Ctx } from "./ctx.js";
import { closest, cmd, fail } from "./fmt.js";

export interface FlagSpec {
  type: "boolean" | "string";
  short?: string;
  /** Shown in help, e.g. `<list>`. */
  value?: string;
  help: string;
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
}

const YES: FlagSpec = { type: "boolean", short: "y", help: "Apply without asking" };

export const COMMANDS: CommandSpec[] = [
  {
    name: "init",
    usage:
      "conveno init [--yes] [--dry-run] [--cli <list>] [--with-permission-relay] [--acp-adapters | --no-acp-adapters]",
    summary: "Set up every supported CLI that is installed",
    flags: {
      yes: YES,
      "dry-run": { type: "boolean", help: "Show the changes and write nothing" },
      cli: {
        type: "string",
        value: "<list>",
        help: "Only these CLIs, comma separated, such as claude,codex",
      },
      "with-permission-relay": {
        type: "boolean",
        help: "Also add the hook for the experimental permission relay (Claude Code, Codex)",
      },
      "acp-adapters": {
        type: "boolean",
        help: "Let ACP workers fetch the Codex and Claude adapters with npx, without asking",
      },
      "no-acp-adapters": {
        type: "boolean",
        help: "Do not let ACP workers fetch adapters; print how to install them",
      },
    },
    notes: [
      "init shows every file it will change, with a diff, and asks first.",
      "Without a terminal it needs --yes, and exits 2 without it.",
      "When Codex or Claude Code is installed without its ACP adapter, init asks once whether npx may fetch it (third-party npm packages, pinned versions). The answer is kept; the two adapter flags change it.",
    ],
  },
  {
    name: "uninstall",
    usage: "conveno uninstall [--yes]",
    summary: "Undo what init changed",
    flags: { yes: { type: "boolean", short: "y", help: "Restore without asking" } },
    notes: [
      "Files that still match what init wrote are restored byte for byte.",
      "Files you or the CLI edited since lose only Conveno's own entries.",
    ],
  },
  {
    name: "status",
    usage: "conveno status [--all]",
    summary: "List online sessions by repo",
    flags: { all: { type: "boolean", help: "Also list offline sessions" } },
  },
  {
    name: "questions",
    usage: "conveno questions [--open]",
    summary: "List questions workers asked the lead",
    flags: { open: { type: "boolean", help: "Only questions that still wait for an answer" } },
    notes: [
      "Workers ask with the ask tool. Answer one with conveno answer.",
      "The old name, conveno tickets, still works.",
    ],
  },
  {
    name: "send",
    usage: "conveno send <to> <text...> [--urgent]",
    summary: "Send a message to a session as you",
    flags: { urgent: { type: "boolean", help: "Mark the message urgent" } },
    notes: [
      "<to> is a session name or id, lead, or device:name for a session on another device.",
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
  },
  {
    name: "lead",
    usage: "conveno lead <session> | conveno lead --clear",
    summary: "Make a session the lead, or clear the lead",
    flags: { clear: { type: "boolean", help: "Make no session the lead" } },
    notes: [
      "The lead gets the questions workers ask and the messages sent to lead.",
      "<session> is a name or id. The old lead is told.",
      "--clear leaves no lead. Workers' questions then wait until you pick one again.",
    ],
    positionals: true,
  },
  {
    name: "answer",
    usage: "conveno answer <ticket> <text>",
    summary: "Answer a worker's question yourself",
    flags: {},
    notes: [
      "The ticket is a full id, or the end or start of one (at least 6 characters).",
      "The worker gets the answer as a message. For a permission request, answer allow or deny.",
    ],
    positionals: true,
  },
  {
    name: "permissions",
    usage: "conveno permissions [relay on|off [session]]",
    summary: "Experimental: let the lead answer a worker's permission prompts",
    flags: { yes: { type: "boolean", short: "y", help: "Add the CLI hook without asking" } },
    notes: [
      "EXPERIMENTAL and off by default. It lets one agent approve another agent's tool calls.",
      "Only for sessions started with conveno spawn or spawn_session, never for one you drive.",
      "Calls outside the worker's repo, network and credential access always stay with you.",
      "The CLI's own prompt takes over when nobody answers in time. SECURITY.md has the threat model.",
      "Without arguments it lists the sessions with the relay on.",
      "The first time, it adds the CLI's PermissionRequest hook (diff, backup, undo with conveno uninstall).",
    ],
    positionals: true,
  },
  {
    name: "forget",
    usage: "conveno forget [<name|pattern>...] [options]",
    summary: "Remove offline sessions from the list",
    flags: {
      offline: { type: "boolean", help: "Every offline session, when no name is given" },
      "older-than": {
        type: "string",
        value: "<duration>",
        help: "Only sessions last seen this long ago, such as 30m, 24h or 7d",
      },
      "dry-run": { type: "boolean", help: "List the sessions and change nothing" },
      yes: { type: "boolean", short: "y", help: "Forget without asking" },
    },
    notes: [
      "A name is an exact session name or a pattern where * matches any run of characters.",
      "Quote a pattern so the shell leaves it alone: conveno forget 'conveno-real-*'.",
      "Only offline sessions are forgotten. A running session is listed as skipped.",
      "Forgetting deletes the queued messages of the session. Messages it sent stay with the receivers.",
      "Without a terminal it needs --yes, and exits 2 without it.",
    ],
    positionals: true,
  },
  {
    name: "spawn",
    usage: "conveno spawn <cli> [options]",
    summary: "Start a worker session of any CLI",
    flags: {
      mode: {
        type: "string",
        value: "window|background|once",
        help: "window: a terminal you can watch (default). background: kept running over ACP. once: one task, then it ends",
      },
      cwd: { type: "string", value: "<dir>", help: "Folder to work in (default: the current one)" },
      name: { type: "string", value: "<name>", help: "Session name (default: the usual one)" },
      task: { type: "string", value: "<text>", help: "The first task" },
      "task-file": { type: "string", value: "<path>", help: "Read the first task from a file" },
      headless: {
        type: "boolean",
        help: "Run in the background: over ACP when the CLI has it, else its one-shot mode",
      },
      acp: {
        type: "boolean",
        help: "Drive the CLI over its ACP server in the background, kept running for messages",
      },
      "one-shot": {
        type: "boolean",
        help: "With --headless: use the CLI's one-shot mode even when it has ACP",
      },
      allow: {
        type: "string",
        value: "<kinds>",
        help: "ACP: tool calls to approve, such as read,search or execute:npm test*",
      },
      yes: { type: "boolean", short: "y", help: "Start without asking" },
    },
    notes: [
      "By default (--mode window) the real CLI opens in a new terminal, so you can watch it and take over.",
      "--mode background is --acp, and --mode once is --headless --one-shot. --mode wins over those flags.",
      "--acp starts the CLI's Agent Client Protocol server in the background. Each message sent to",
      "the worker becomes its next prompt: right away when it is idle, else when its turn ends.",
      "Tool calls that need approval are denied unless --allow covers them. Follow it with",
      "conveno attach, end it with conveno stop. claude and codex need an ACP adapter installed.",
      "--headless uses ACP when the CLI's ACP server is installed. Otherwise, or with --one-shot,",
      "it runs the CLI's one-shot mode, which needs a task, runs it and exits.",
      "Waits until the session registers, then prints its name.",
      "Without a terminal of your own it needs --yes, and exits 2 without it.",
      "At most 8 spawned sessions run at once; CONVENO_SPAWN_MAX changes that.",
    ],
    positionals: true,
  },
  {
    name: "stop",
    usage: "conveno stop <worker>",
    summary: "Stop a background worker",
    flags: {},
    notes: [
      "An ACP worker cancels its current turn, stops its CLI and tells the session that spawned it.",
      "A one-shot --headless run is ended. A worker in a terminal is yours to close.",
    ],
    positionals: true,
  },
  {
    name: "attach",
    usage: "conveno attach <worker> [options]",
    summary: "Follow an ACP worker's turns (read-only)",
    flags: {
      lines: { type: "string", value: "<n>", help: "Recent entries to print first (default 20)" },
      "no-follow": { type: "boolean", help: "Print the recent entries and exit" },
    },
    notes: ["Nothing typed here reaches the worker. Message it with send to give it work."],
    positionals: true,
  },
  {
    name: "auto",
    usage: "conveno auto [on|off|resume] [<session>]",
    summary: "Turn auto mode on or off for a session",
    flags: {},
    notes: [
      "In auto mode, waiting messages become the session's next prompt when a turn ends, and an",
      "idle Claude Code or OpenCode session is woken. Off: they arrive at the next prompt you type.",
      "Limit: 20 automatic turns per hour, and chains of sessions answering each other stop after 20.",
      "resume lifts a pause by the limit; on also lifts it. The lead may resume once per hour.",
      "conveno auto limit <n|default> [<session>] changes the limit for one session.",
      "Without a session name it changes the session it runs in, such as `! conveno auto on` in Claude Code.",
      "Without arguments it lists the sessions with their auto state.",
    ],
    positionals: true,
  },
  {
    name: "peek",
    usage: "conveno peek <session> [-n <turns>] [--raw-json]",
    summary: "Read what another session did lately",
    flags: {
      n: {
        type: "string",
        short: "n",
        value: "<turns>",
        help: "How many recent turns, 1 to 50 (default 10)",
      },
      "raw-json": { type: "boolean", help: "Print the daemon's answer as JSON" },
    },
    notes: [
      "peek shows the last prompts, replies and tool calls of a session on this machine.",
      "Secrets are redacted on a best-effort basis. Redaction cannot be turned off.",
      "conveno peek on|off [session] allows or stops other sessions reading yours.",
      "Without a session, on and off apply to every session that is online now.",
      "The daemon log records who peeked at whom, never what was read.",
      "Peek works for Claude Code, Codex, OpenCode, Copilot and Grok. Cursor and Antigravity answer that peek is not supported yet.",
    ],
    positionals: true,
  },
  {
    name: "devices",
    usage: "conveno devices [pair|join|revoke|rename|accept|reset]",
    summary: "Pair your machines over the relay (Pro)",
    flags: {
      yes: { type: "boolean", short: "y", help: "Revoke, accept or reset without asking" },
    },
    notes: [
      "conveno devices lists your devices. revoke takes a device name or id, rename a new name.",
      "pair runs on a device you already use, join on the new one, at the same time.",
      "Each device shows an 8-digit code. Type the code from the other screen on each device.",
      "revoke removes a device for good: it can no longer read or send for your sessions.",
      "accept <head> ends a device list conflict by taking the relay's list with that head.",
      "reset forgets this device's list after you reset your devices on the account page.",
      "Needs a Conveno Pro login on both devices.",
    ],
    positionals: true,
  },
  {
    name: "relay",
    usage: "conveno relay status",
    summary: "Show the relay connection",
    flags: {},
    positionals: true,
  },
  {
    name: "doctor",
    usage: "conveno doctor [--cli <list>] [--verbose]",
    summary: "Check each CLI and the daemon",
    flags: {
      verbose: {
        type: "boolean",
        help: "Also list each piece Conveno adds to a CLI (MCP server, hooks, plugin) as ok, missing or old",
      },
      cli: {
        type: "string",
        value: "<list>",
        help: "Only these CLIs, comma separated, such as claude,codex",
      },
    },
  },
  {
    name: "login",
    usage: "conveno login [--no-browser]",
    summary: "Sign in to your Conveno account",
    flags: { "no-browser": { type: "boolean", help: "Print the sign-in link, do not open it" } },
    notes: [
      "login shows a code and a link. Approve the code in your browser and the terminal signs in.",
      "The account is only for Conveno Pro. Everything on this machine works without one.",
      "The tokens are kept in the data dir, in account.json, readable by you only.",
    ],
  },
  {
    name: "logout",
    usage: "conveno logout",
    summary: "Sign out and delete the saved tokens",
    flags: {},
  },
  {
    name: "account",
    usage: "conveno account",
    summary: "Show your plan and trial",
    flags: {},
  },
  {
    name: "daemon",
    usage: "conveno daemon start|stop|status",
    summary: "Manage the background daemon",
    flags: {},
    positionals: true,
  },
  {
    name: "mcp",
    usage: "conveno mcp --cli <cli>",
    summary: "MCP server on stdio (CLIs launch this)",
    flags: { cli: { type: "string", value: "<cli>", help: "claude, codex or opencode" } },
  },
  {
    name: "hook",
    usage: "conveno hook <cli> <event>",
    summary: "Hook entry (CLIs launch this)",
    flags: {},
    positionals: true,
  },
];

export const COMMAND_NAMES = COMMANDS.map((c) => c.name);

/** `conveno <command> --help`. */
export function commandHelp(ctx: Ctx, spec: CommandSpec): string {
  const t = ctx.theme;
  const lines = [spec.summary, "", `Usage: ${spec.usage}`];
  const flags = Object.entries(spec.flags);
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
    return { values: r.values as Parsed["values"], positionals: r.positionals };
  } catch (e) {
    const t = ctx.theme;
    const code = (e as NodeJS.ErrnoException).code;
    const message = e instanceof Error ? e.message : "";
    const unknown = /Unknown option '(-{1,2}[^']+)'/.exec(message)?.[1];
    if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && unknown) {
      const suggestion = closest(unknown.replace(/^-+/, ""), Object.keys(spec.flags));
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
