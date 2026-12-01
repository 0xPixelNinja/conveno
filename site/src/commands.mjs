// The command reference. `usage` must equal the `usage` string of the same command in
// packages/cli/src/args.ts: `pnpm --filter @conveno/site docs:check` fails when it does not,
// when a command is missing here, or when one documented here no longer exists.

export const COMMANDS = [
  {
    name: "init",
    usage:
      "conveno init [--yes] [--dry-run] [--cli <list>] [--with-permission-relay] [--acp-adapters | --no-acp-adapters]",
    body: `<p>Finds the supported CLIs on this machine and shows a diff of every config file it would change. It asks before it writes and backs each file up first. Without a terminal it needs <code>--yes</code> and exits 2 without it.</p>
<p>When Codex or Claude Code is installed and its ACP adapter is not on PATH, <code>init</code> then asks once whether <code>conveno spawn --acp</code> may fetch the adapter with <code>npx</code> at a pinned version (see <a href="/docs/spawn/">Spawn</a>). The answer is kept in <code>settings.json</code> in the data folder and not asked again. With <code>--yes</code> or without a terminal nothing is asked or saved.</p>`,
    flags: [
      ["--yes, -y", "Apply without asking."],
      ["--dry-run", "Show the changes and write nothing."],
      [
        "--cli &lt;list&gt;",
        "Only these CLIs, comma separated, such as <code>claude,codex</code>.",
      ],
      [
        "--with-permission-relay",
        "Experimental. Also add the PermissionRequest hook of Claude Code and Codex. It does nothing until you turn the relay on for a session.",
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
    usage: "conveno status [--all]",
    body: `<p>Online sessions grouped by repo, with the lead marked. A footer says how many offline sessions are hidden.</p>`,
    flags: [["--all", "Also list offline sessions."]],
  },
  {
    name: "questions",
    usage: "conveno questions [--open]",
    body: `<p>Lists the questions workers asked the lead, with the asker, the target, the status and the question. The old name, <code>conveno tickets</code>, still works. See <a href="/docs/tickets/">Questions</a>.</p>`,
    flags: [["--open", "Only questions that still wait for an answer."]],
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
    body: `<p>Makes a session the lead, or with <code>--clear</code> leaves no lead (workers' questions then wait until you pick one). The lead gets the questions workers ask and the messages sent to <code>lead</code>. The old lead is told.</p>`,
  },
  {
    name: "answer",
    usage: "conveno answer <ticket> <text>",
    body: `<p>Answers a ticket yourself. The ticket is a full id, or the end or start of one with at least 6 characters. The worker gets the answer as a message. For a permission request the answer is <code>allow</code> or <code>deny</code>.</p>`,
  },
  {
    name: "permissions",
    usage: "conveno permissions [relay on|off [session]]",
    body: `<p><strong>Experimental, off by default.</strong> Lets the lead answer a worker's permission prompts. It works only for sessions started with <code>conveno spawn</code> or <code>spawn_session</code>, for Claude Code and Codex. Without arguments it lists the sessions with the relay on. The first <code>relay on</code> adds the CLI's PermissionRequest hook after showing the diff. Calls outside the worker's repo, network and credential access always stay with you, and the CLI's own prompt takes over when nobody answers in time. See <a href="/docs/tickets/#permission-relay">Tickets</a>.</p>`,
    flags: [["--yes, -y", "Add the CLI hook without asking."]],
  },
  {
    name: "forget",
    usage: "conveno forget [<name|pattern>...] [options]",
    body: `<p>Removes offline sessions from the list, for example the leftovers of deleted test repos. A name is exact, or a pattern where <code>*</code> matches any run of characters. Quote a pattern so the shell leaves it alone: <code>conveno forget 'conveno-real-*'</code>.</p>
<p>It lists what it will remove and asks. A running session that matches is listed as skipped and never removed. Forgetting deletes the queued messages of the session; messages it sent stay with the receivers. Without a terminal it exits 2 unless you pass <code>--yes</code>. The daemon also forgets offline sessions whose folder has been missing for 5 minutes and that have no unread messages.</p>`,
    flags: [
      ["--offline", "Every offline session, when no name is given."],
      [
        "--older-than &lt;duration&gt;",
        "Only sessions last seen this long ago, such as <code>30m</code>, <code>24h</code> or <code>7d</code>.",
      ],
      ["--dry-run", "List the sessions and change nothing."],
      ["--yes, -y", "Forget without asking."],
    ],
  },
  {
    name: "spawn",
    usage: "conveno spawn <cli> [options]",
    body: `<p>Starts a worker session of <code>claude</code>, <code>codex</code>, <code>opencode</code>, <code>cursor</code>, <code>copilot</code>, <code>antigravity</code> or <code>grok</code> and prints its name once it registers. The CLI must be installed. See <a href="/docs/spawn/">Spawn</a> for terminals, limits and the agent-side tool.</p>`,
    flags: [
      [
        "--mode &lt;window|background|once&gt;",
        "<code>window</code> opens a terminal you can watch (default). <code>background</code> keeps it running over ACP. <code>once</code> runs one task and ends. Wins over <code>--headless</code>, <code>--acp</code> and <code>--one-shot</code>.",
      ],
      [
        "--cwd &lt;dir&gt;",
        "Folder to work in. Default: the current one, which must be inside your home folder.",
      ],
      ["--name &lt;name&gt;", "Session name. A taken or reserved name is refused."],
      ["--task &lt;text&gt;", "The first task, at most 16000 characters."],
      ["--task-file &lt;path&gt;", "Read the first task from a file."],
      [
        "--headless",
        "Run in the background: over ACP when the CLI's ACP server is installed, otherwise the CLI's one-shot mode, which needs a task, runs it and exits.",
      ],
      [
        "--acp",
        "Drive the CLI through its Agent Client Protocol server in the background. It keeps running, and each message becomes its next prompt.",
      ],
      ["--one-shot", "With --headless: use the one-shot mode even when the CLI has ACP."],
      [
        "--allow &lt;kinds&gt;",
        "ACP: tool calls to approve without asking, such as <code>read,search</code> or <code>execute:npm test*</code>. Default: none.",
      ],
      ["--yes, -y", "Start without asking."],
    ],
  },
  {
    name: "stop",
    usage: "conveno stop <worker>",
    body: `<p>Stops a background worker. An ACP worker cancels its current turn, ends its CLI and everything it started, tells the session that spawned it, and goes offline. A one-shot <code>--headless</code> run is ended. A worker in a terminal is yours to close.</p>`,
  },
  {
    name: "attach",
    usage: "conveno attach <worker> [options]",
    body: `<p>Prints an ACP worker's recent prompts, answers, tool calls and permission answers, and follows new ones until it stops or you press Ctrl+C. Read-only: message the worker to give it work.</p>`,
    flags: [
      ["--lines &lt;n&gt;", "Recent entries to print first. Default 20."],
      ["--no-follow", "Print the recent entries and exit."],
    ],
  },
  {
    name: "auto",
    usage: "conveno auto [on|off|resume] [<session>]",
    body: `<p>Turns <a href="/docs/delivery/#auto-mode">auto mode</a> on or off for a session. In auto mode, waiting messages become the session's next prompt when a turn ends, and an idle Claude Code or OpenCode session is woken. Off, they arrive at the next prompt you type.</p>
<p>Without a session name it changes the session it runs in, such as <code>! conveno auto on</code> in Claude Code. Without arguments it lists the sessions with their auto state. <code>resume</code> lifts a pause by the limit, and <code>on</code> also lifts it. <code>conveno auto limit &lt;n|default&gt; [&lt;session&gt;]</code> changes the limit for one session.</p>`,
  },
  {
    name: "peek",
    usage: "conveno peek <session> [-n <turns>] [--raw-json]",
    body: `<p>Reads the last prompts, replies and tool calls of another session on this machine, with secrets redacted. Redaction cannot be turned off and is best effort. See <a href="/docs/peek/">peek</a>.</p>
<p><code>conveno peek on|off [session]</code> allows or stops other sessions reading yours. Without a session it covers every session online now.</p>`,
    flags: [
      ["-n &lt;turns&gt;", "How many recent turns, 1 to 50 (default 10)."],
      ["--raw-json", "Print the daemon's answer as JSON."],
    ],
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
    usage: "conveno doctor [--cli <list>] [--verbose]",
    body: `<p>Checks each CLI and the daemon, and says how to fix what is wrong. A part that exists but is out of date shows as <code>needs update</code>; run <code>conveno init</code> to change only the lines that differ. <code>--cli claude,codex</code> checks only those CLIs and ignores problems in the others. <code>--verbose</code> also lists each piece Conveno added to each CLI (MCP server, each hook, plugin file) as <code>ok</code>, <code>missing</code> or <code>old</code>.</p>`,
    flags: [["--verbose", "List each piece Conveno added to each CLI, with its state."]],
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
    body: `<p>Controls the local daemon. It also starts when a CLI opens the Conveno MCP server, and exits when no session has been online for a while. Only <code>daemon start</code> and the MCP server start it; <code>status</code>, <code>doctor</code>, <code>init</code> and the other commands never do.</p>`,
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
      "The CLIs launch this. You do not run it yourself. The same goes for <code>spawn-run</code>, which a spawned terminal runs, and <code>acp-host</code>, which <code>conveno spawn --acp</code> runs.",
  },
];

// Commands that exist on a branch and not on main yet. docs:check fails when one of these shows
// up in packages/cli/src/args.ts, which is the reminder to move it into COMMANDS.
export const SOON_COMMANDS = [];
