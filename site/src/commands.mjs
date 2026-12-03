// The command reference. `usage` must equal the `usage` string of the same command in
// packages/cli/src/args.ts: `pnpm --filter @conveno/site docs:check` fails when it does not,
// when a command is missing here, or when one documented here no longer exists.

export const COMMANDS = [
  {
    name: "setup",
    usage:
      "conveno setup [--yes] [--dry-run] [--cli <list>] [--lead <cli>] [--worker-access <level>]",
    body: `<p>In a terminal, walks you through connecting your AI tools: which ones you use, who is in charge, installing any that are missing, and an optional sign-in. Plain <code>conveno</code> does the same on a first run. With <code>--yes</code>, or without a terminal, it applies the changes without asking, like <code>init --yes</code>. Every file it changes is backed up first. Approving Conveno inside Codex and Antigravity is offered too, so they do not ask you the first time; it defaults to yes, and <code>--accept</code> limits which steps are taken.</p>`,
    flags: [
      ["--yes, -y", "Apply without asking."],
      ["--dry-run", "Show the changes and write nothing."],
      [
        "--cli &lt;list&gt;",
        "Only these tools, comma separated, such as <code>claude,codex</code>.",
      ],
      [
        "--lead &lt;cli&gt;",
        "The tool that should be in charge when it starts, such as <code>claude</code>.",
      ],
      [
        "--worker-access &lt;read|edit|full&gt;",
        'What background workers may do without asking: <code>read</code>, <code>edit</code> or <code>full</code> (the default). See <a href="/docs/spawn/#access">worker access</a>.',
      ],
      [
        "--accept &lt;ids&gt;",
        "Say yes to only these optional steps, comma separated, such as <code>codex-trust-hooks</code>. Without it, <code>--yes</code> takes each step's default.",
      ],
    ],
  },
  {
    name: "init",
    usage: "conveno init [--yes] [--dry-run] [--cli <list>] [--acp-adapters | --no-acp-adapters]",
    body: `<p>Finds the supported CLIs on this machine and shows a diff of every config file it would change. It asks before it writes and backs each file up first. Without a terminal it needs <code>--yes</code> and exits 2 without it. Approving Conveno inside Codex and Antigravity is offered too, so they do not ask you the first time; it defaults to yes, and <code>--accept</code> limits which steps are taken.</p>
<p>When Codex or Claude Code is installed and its ACP adapter is not on PATH, <code>init</code> then asks once whether <code>conveno spawn</code> may fetch the adapter with <code>npx</code> at a pinned version (see <a href="/docs/spawn/">Spawn</a>). The answer is kept in <code>settings.json</code> in the data folder and not asked again. With <code>--yes</code> or without a terminal nothing is asked or saved.</p>`,
    flags: [
      ["--yes, -y", "Apply without asking."],
      ["--dry-run", "Show the changes and write nothing."],
      [
        "--cli &lt;list&gt;",
        "Only these CLIs, comma separated, such as <code>claude,codex</code>.",
      ],
      [
        "--accept &lt;ids&gt;",
        "Say yes to only these optional steps, comma separated, such as <code>codex-trust-hooks</code>. Without it, <code>--yes</code> takes each step's default.",
      ],
      [
        "--acp-adapters",
        "Let ACP workers fetch the Codex and Claude adapters with <code>npx</code>, without asking. Replaces an earlier answer.",
      ],
      [
        "--no-acp-adapters",
        "Do not let ACP workers fetch adapters; print how to install them yourself. Replaces an earlier answer.",
      ],
    ],
  },
  {
    name: "uninstall",
    usage: "conveno uninstall [--yes]",
    body: `<p>Undoes every install that has not been undone, newest first. A file that still matches what <code>init</code> wrote is restored byte for byte. If the CLI or you edited it since, only Conveno's own entries are removed.</p>`,
    flags: [["--yes, -y", "Restore without asking."]],
  },
  {
    name: "status",
    usage: "conveno status",
    body: `<p>Online sessions grouped by repo, with the lead marked.</p>`,
  },
  {
    name: "send",
    usage: "conveno send <to> <text...> [--urgent]",
    body: `<p>Sends a message as you. <code>&lt;to&gt;</code> is a session name or id, <code>lead</code>, or <code>device:name</code> for a session on another device (not supported yet, the command says so). Give <code>-</code> as the text to read it from standard input.</p>`,
    flags: [["--urgent", "Mark the message urgent."]],
  },
  {
    name: "rename",
    usage: "conveno rename <session> <new-name>",
    body: `<p>Gives an online session a new name. A name already used by an online session is refused.</p>`,
  },
  {
    name: "lead",
    usage: "conveno lead <session> | conveno lead --clear",
    body: `<p>Makes a session the lead, or with <code>--clear</code> leaves no lead. Messages sent to <code>lead</code> go to the lead. The old lead is told. Each change is logged in <code>logs/lead.log</code> in the data folder. On the home screen, <code>l</code> asks y/n first.</p>`,
  },
  {
    name: "spawn",
    usage: "conveno spawn <cli> [options]",
    body: `<p>Starts a worker session of <code>claude</code>, <code>codex</code>, <code>opencode</code>, <code>antigravity</code> or <code>grok</code> and prints its name once it registers. The CLI must be installed. By default the worker runs in the background and stays alive: each message sent to it becomes its next prompt. Calls the preset does not cover are asked of the session that spawned it, which answers with the <code>answer_permission</code> tool; the <code>spawn_session</code> tool takes the same <code>access</code> and <code>allow</code>. See <a href="/docs/spawn/">Spawn</a> for windows, limits and the agent-side tools.</p>`,
    flags: [
      [
        "--window",
        "Open the real CLI in a terminal window you can watch and take over. Without it the worker runs in the background.",
      ],
      [
        "--cwd &lt;dir&gt;",
        "Folder to work in. Default: the current one, which must be inside your home folder.",
      ],
      ["--name &lt;name&gt;", "Session name. A taken or reserved name is refused."],
      ["--task &lt;text&gt;", "The first task, at most 16000 characters."],
      ["--task-file &lt;path&gt;", "Read the first task from a file."],
      [
        "--access &lt;read|edit|full&gt;",
        'Background: what the worker may do without asking. Without it, your setting applies; <code>full</code> unless changed. See <a href="/docs/spawn/#access">worker access</a>.',
      ],
      [
        "--model &lt;name&gt;",
        "The CLI's own model name. Default: your setting for that CLI, else the CLI's default. See <a href=\"/docs/spawn/#model\">model and effort</a>.",
      ],
      [
        "--effort &lt;name&gt;",
        "The CLI's own effort name. Default: your setting for that CLI, else the CLI's default.",
      ],
      ["--yes, -y", "Start without asking."],
    ],
  },
  {
    name: "stop",
    usage: "conveno stop <worker>",
    body: `<p>Stops a background worker. It cancels its current turn, ends its CLI and everything it started, tells the session that spawned it, and goes offline. A worker in a window is yours to close.</p>`,
  },
  {
    name: "devices",
    usage: "conveno devices [pair|join|revoke|rename|accept|reset]",
    body: `<p>Pro. Lists your devices, their state and the device list's head hash, to compare across machines. <code>pair</code> runs on a device you already use and <code>join</code> on the new one, at the same time: each shows its own 8-digit code, and you type each code into the other device. Three wrong codes stop the pairing. <code>revoke &lt;name&gt;</code> takes a device name or id and removes that device for good. <code>rename &lt;name&gt;</code> names this one. Both devices need a Pro login.</p>
<p>If the device list has a conflict, the command says so and exits 1. <code>accept &lt;head&gt;</code> takes the relay's list with the head that a trusted device shows. <code>reset</code> makes this device forget its list so it can be paired again. Run it after you reset your devices on the account page, which needs a GitHub sign-in from the last 5 minutes. See <a href="/docs/pro/">Pro</a>.</p>`,
    flags: [["--yes, -y", "Revoke, accept or reset without asking."]],
  },
  {
    name: "relay",
    usage: "conveno relay status",
    body: `<p>Pro. Shows the relay connection, this device, the device list head, the other devices and any device list conflict. It exits 1 while there is a conflict.</p>`,
  },
  {
    name: "doctor",
    usage: "conveno doctor [--cli <list>]",
    body: `<p>Checks each CLI and the daemon, and says how to fix what is wrong. A part that exists but is out of date shows as <code>needs update</code>; run <code>conveno init</code> to change only the lines that differ. <code>--cli claude,codex</code> checks only those CLIs and ignores problems in the others.</p>`,
  },
  {
    name: "login",
    usage: "conveno login [--no-browser]",
    body: `<p>Signs in to your Conveno account, which is only for Pro. It shows a code and a link, opens your browser and waits for you to approve the code. Approve only if the code in the browser matches the one in the terminal. The code lasts 15 minutes. You sign in to the account page with GitHub or a passkey. The tokens go to <code>account.json</code> in the data dir, readable by you only. The local mesh does not need an account.</p>`,
    flags: [["--no-browser", "Print the sign-in link and do not open it."]],
  },
  {
    name: "logout",
    usage: "conveno logout",
    body: `<p>Ends the login on the server and deletes the saved tokens. If the server cannot be reached, it removes the login from this machine only and tells you to sign out everywhere on the account page.</p>`,
  },
  {
    name: "account",
    usage: "conveno account",
    body: `<p>Shows your account name, your plan, the days left in a trial or the renewal date, and a warning when the last payment failed. Payments are in test mode during the 0.2.0 release candidate.</p>`,
  },
  {
    name: "daemon",
    usage: "conveno daemon start|stop|status",
    body: `<p>Hidden from the help, and it keeps working. Controls the local daemon. It also starts when a CLI opens the Conveno MCP server, and exits when no session has been online for a while. Only <code>daemon start</code> and the MCP server start it; <code>status</code>, <code>doctor</code>, <code>init</code> and the other commands never do.</p>`,
  },
  {
    name: "mcp",
    usage: "conveno mcp --cli <cli>",
    body: `<p>The MCP server on stdio.</p>`,
    hidden: "The CLIs launch this. You do not run it yourself.",
  },
  {
    name: "hook",
    usage: "conveno hook <cli> <event>",
    body: `<p>The hook entry the CLIs call to deliver waiting messages.</p>`,
    hidden:
      "The CLIs launch this. You do not run it yourself. The same goes for <code>spawn-run</code>, which a spawned terminal runs, and <code>acp-host</code>, which <code>conveno spawn</code> runs.",
  },
];

// Commands that exist on a branch and not on main yet. docs:check fails when one of these shows
// up in packages/cli/src/args.ts, which is the reminder to move it into COMMANDS.
export const SOON_COMMANDS = [];
