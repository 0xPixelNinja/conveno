# Real-CLI check

Runs Conveno against the real Claude Code, OpenCode, Codex, Antigravity (`agy`) and Grok Build on your computer, for the ones that are installed and signed in. The CI tests use fake CLIs; this is the only check that uses the real ones.

It runs on your real home directory because the real CLIs need your logins. It changes CLI config only through `conveno init`, prints the plan first, and does not apply anything without approval.

## Run it

```sh
node packages/e2e/real-cli/run.mjs                 # asks before applying (needs a terminal)
node packages/e2e/real-cli/run.mjs --approve-init  # no terminal: you have approved the plan
```

Options: `--conveno <cmd or script>` (a `.js` or `.mjs` path runs through the current Node, so no `.cmd` shim is needed), `--clis claude,opencode,codex,antigravity,grok` (`agy` also works for `antigravity`), `--steps`, `--skip`, `--no-auto`, `--keep-installed`, `--manual`, `--data-dir`, `--report <file>`, `--timeout <sec>` (per agent run), `--step-timeout <sec>` (cap for a whole step), `--print-manual`.

`--steps` and `--skip` take a comma list and choose among the pair and wake steps; setup (`prereq`, `init`, `doctor`, `daemon`, `hook-smoke`) and the cleanup (`uninstall`) always run. An entry is a step id (`pair-grok-claude`), a group (`pair`, `auto`) or a CLI name (`grok` is its pair and auto steps; `agy` also works). On a small computer, run a few steps at a time: `--steps pair-grok-claude,pair-antigravity-claude`. The steps run one after another, and every agent process tree (the CLI, its `conveno mcp` servers, its shells) is ended when its step ends, with `taskkill /T` on Windows and a process group elsewhere.

Without a terminal and without `--approve-init` the script prints the plan, writes the report and exits with code 2. A script or agent that runs it for someone else should show them that plan, then re-run with `--approve-init` once they agree.

## Prerequisites

- Node 24 or newer, git, and `conveno` on PATH (or `--conveno <path>`). On Windows, commands are resolved on PATH with PATHEXT, and `.cmd` shims run through `cmd.exe` with one quoted command line (shared with the CLI: `packages/core/src/win-spawn.ts`, loaded by Node's type stripping).
- Claude Code installed and signed in. It is the receiver in every pair. Without it nothing can be tested: every step is reported as skipped, nothing is changed, and the script exits 0 (it prints "Nothing was tested").
- The other CLIs are optional. A CLI that is not installed, or not signed in, is a skipped step with the reason in the report.
- Sign-in is detected from output, never from a credential file. Before anything is changed the script runs `claude auth status`. The other CLIs have no such command, so their first run decides (`codex login status` is not used: with a custom `model_provider` and `env_key`, such as a gateway, it says "Not logged in" although `codex exec` works): a failed run whose output matches that CLI's "not signed in" message (for example Grok's "Not signed in", Antigravity's "Authentication required", Codex's "401 Unauthorized") becomes a skip, and a CLI that waits for a browser login is stopped at once. The matching texts are in `clis.ts`; OpenCode's is a best guess.
- Do not run it while you have important Conveno sessions open: it stops the daemon at the end.

## What it does

| Step | What |
|---|---|
| `prereq` | Checks Node, `conveno --version`, which CLIs are installed and (for Claude Code and Codex) signed in, and which optional parts this conveno build has (`doctor --cli`). |
| plan | Prints the plan and the exact config changes (`conveno init --dry-run` when this build has it, otherwise tells you `conveno init` shows the diff). Asks for approval. |
| `init` | `conveno init --yes --cli <detected>`. Conveno backs up each file it edits. |
| `doctor` | `conveno doctor --cli <targets>` has a row for every target CLI and exits 0. Only the CLIs under test count: another CLI on the computer may have outdated hooks or a broken config, and that is not what this run checks. A conveno build without `doctor --cli` is run unscoped and judged by the rows of the targets only. |
| `daemon` | `conveno daemon start`, then `status`. |
| `hook-smoke` | `conveno hook claude UserPromptSubmit` prints nothing and exits 0 when no session owns the calling pid. |
| `pair-claude-claude` | Two `claude -p` processes in temporary git repos. The receiver calls `whoami` and polls `inbox` (with `sleep 5` between polls). When it shows in `conveno status`, the sender calls `whoami`, `list_sessions` and `send`. |
| `pair-opencode-claude` | Same, with `opencode run` as the sender. |
| `pair-codex-claude` | Same, with `codex exec` as the sender. `conveno init` writes `default_tools_approval_mode = "approve"` on the `conveno` server in `~/.codex/config.toml`, so Codex does not ask before each Conveno tool call, and the run needs no approval flag. |
| `pair-antigravity-claude` | Same, with `agy -p <prompt>` as the sender. `conveno init` adds the `mcp(conveno/*)` permission rule. A first run that prints "Authentication required" is stopped at once. |
| `pair-grok-claude` | Same, with `grok -p <prompt> --max-turns 12 --no-memory` as the sender. `conveno init` adds the permission rule for the Conveno tools. |
| `auto-<cli>` | Waking at the end of a turn, for Claude Code first and then each other installed CLI. The receiver is a one-shot run that calls `whoami` 12 times in a row, which keeps its turn open. The scripted session is started before the receiver, so the message is not sent after the turn is over; the report keeps the times (`timingMs`). When `conveno status` shows it busy, a scripted MCP session (`conveno mcp --cli grok`, so no model call) sends it a message. The message must reach the receiver at the end of its turn, with no `inbox` call: the database row leaves `queued`, and the receiver's reply contains the text. A one-shot mode that never runs Conveno's hooks never shows busy: that is a skip for every CLI but Claude Code, which fails. A hook that runs but does not continue the turn is a failure. |
| `liveness` | After the CLIs exit, no test session is shown as online within 90 s (the daemon checks on a timer). |
| `manual` (only with `--manual`) | The two-terminal interactive check below. |
| `uninstall` | `conveno daemon stop`, `conveno uninstall --yes`, then `conveno doctor`. Runs in a `finally` block, so it also runs after a failed init or pair. Skipped with `--keep-installed`. |
| `stale-cleanup` | Only when an earlier run was killed. See below. |

Each pair is checked three ways: the agents' replies, the exit codes, and a read-only query of `<data dir>/conveno.db` for the message (it must exist and be `read` or `acked`).

Every step has a time limit: `--timeout` for each agent run (default 300 s) and `--step-timeout` for the whole step (default 900 s). A step that runs out of time fails, and the agent processes it started are killed.

Prompts are one or two lines, and the probe messages cost nothing. The costs are the Claude Code receiver of each pair and auto step, one run of each sender and one run of each wake receiver.

The script does not read any CLI config or credential file. The one file of Conveno's own it reads is `<data dir>/settings.json`, for the copy it puts back. To confirm the files were restored byte for byte, use the backups that `conveno uninstall` reports.

## If a run is killed

A `finally` block cannot run after SIGKILL (a low-memory reaper can send it), so the uninstall step is skipped and Conveno stays installed. To catch this, the script writes `real-cli-run.json` in Conveno's data directory before `conveno init` and removes it after `conveno uninstall` succeeds. It writes none with `--keep-installed`.

At the start of a run, if that file exists, the script shows it (start time, pid, CLIs, nonce) and runs `conveno daemon stop` and `conveno uninstall --yes`, and puts back Conveno's `settings.json`, before anything else. That edits your config, so the approval rules are the same as for init: it asks in a terminal, and without one it changes nothing and exits with code 2 unless `--approve-init` is given. If the cleanup fails, the file stays and the next run tries again. Delete the file by hand only if you have already removed Conveno yourself.

## Report

`real-cli-report.json` (or `--report`) holds, per step, `status` (`pass`, `fail`, `skip`), `detail`, `ms` and `data` (agent replies, database rows, command output). A failed pair keeps the agents' output in `data` so the cause can be read without re-running. The top level has the platform, Node version, and a nonce used in every test message.

## Interactive check (`--manual`)

This is the one place hook delivery to the next turn can be seen, because it needs a session that is already open when the message arrives. The script prints two commands and the prompts to paste; `node run.mjs --print-manual` prints the prompts alone.

1. Terminal 1: `cd <repo 1> && claude`. Terminal 2: `cd <repo 2> && claude`.
2. Terminal 1, in order:
   - `Call the conveno whoami tool and tell me my session name.`
   - `Call the conveno list_sessions tool and tell me who else is online.`
   - `Use the conveno send tool to send "<nonce> hello from terminal 1" to <terminal 2 name>.`
3. Terminal 2, in order:
   - `Call the conveno whoami tool and tell me my session name.`
   - `Reply with the single word ok.` (the hook should inject the message into this turn)
   - `Call the conveno inbox tool and quote the message you got, word for word.`
4. Expected: Terminal 2 knows the message text after step 2 without having called `inbox`; the `inbox` output starts with `[conveno] Message from <terminal 1 name> (claude)` and says it is "not from the user".
5. Press Enter in the script. It checks the database for the nonce and records the mailbox states.

For OpenCode, replace `claude` with `opencode`. OpenCode has no next-turn delivery; its plugin wakes an idle session in auto mode, so check the message arrives without an `inbox` call.

## Idle wake (`wake.mjs`)

`run.mjs` runs every CLI one-shot, so a session that sits idle and has to be woken is never tested there. `wake.mjs` starts each real CLI interactively in a real terminal (tmux on Linux and macOS, a new console window on Windows) with a first prompt, so no key is pressed after launch. The prompt tells the agent to send `READY-<id>` to a scripted receiver session and stop, and to answer a later `WAKE-<id>-N` message by sending `ACK-<id>-N`.

```sh
node packages/e2e/real-cli/wake.mjs --approve-setup --conveno <path to bin.js> --clis claude,agy --report wake-report.json
```

Per CLI it checks, with timings: the session registers; the first turn ends and the session is idle; then, twice in a row, `conveno send` makes the session go busy within `--wake-limit` (15 s), the message leaves `queued`, the agent's `ACK` reaches the receiver, and the session is idle again (held for 1.5 s; shorter idle spells between busy ones are counted as flickers). The CLI and its process tree are then closed and the session must go offline.

Hook run times: the script sets `CONVENO_HOOK_TIMING_LOG` (an opt-in log written by `conveno hook`, one line per run: cli, event, ms, process ms, timeout yes/no). A run past the 2 s hook limit fails the step; the report lists per-event maxima under `hookTimings`. Codex starts hooks with its own environment, so the variable is passed with `-c shell_environment_policy.set...`.

Options: `--conveno`, `--clis`, `--parallel` (all CLIs at once; timings are noisier), `--approve-setup`, `--keep-installed`, `--data-dir`, `--work-dir`, `--report`, `--start-timeout`, `--turn-timeout`, `--wake-timeout`, `--round-timeout`, `--wake-limit`.

Prompts that would need a key are avoided in each CLI's documented way, for the test folder only, and undone afterwards: Claude Code (`projects[<dir>].hasCompletedOnboarding`/`hasTrustDialogAccepted` in `~/.claude.json`), Codex (`[projects.'<dir>'] trust_level` in `config.toml`), Antigravity (`trustedWorkspaces`), Grok (`--trust`). Conveno's own approval in Codex (its hooks) comes from `conveno setup --yes --accept codex-trust-hooks`, as for a person; setup allows Antigravity's relay command by default. No "skip all permissions" flag is used. Where a CLI still asks for a key, the step fails with the text of its console in the report (`data.screen`).

On Windows the script must run inside the interactive desktop session (a scheduled task created with `/IT`), because the CLIs are signed in there and need a console window.

## Helper permissions (`perm.mjs`)

Checks `conveno spawn <cli> --access read|edit|full` against the real CLIs. The script plays two parts. It is the person: it connects to the daemon over its IPC as a `cli` connection (the Unix socket or Windows pipe, the `daemon.token` handshake, the same newline JSON-RPC as `@conveno/client`), watches every helper's open needs and answers each one with `needs.answer` and `via: "tui"`. It is also the session that starts the helpers: it registers a fake session (`permstarter-<nonce>`) with the daemon, keeps it alive with a heartbeat every 10 s, and runs `conveno spawn` as its own child process, so the starter is found from the process ancestry. It reads that session's inbox (`message.inbox`, `message.ack`) for the helper's reply, and unregisters the session at the end.

```sh
node packages/e2e/real-cli/perm.mjs --approve-setup --conveno <path to bin.js> --clis claude,codex --report perm-report.json
```

Each CLI gets two helpers, each in its own folder with three seed files. All helpers of all CLIs run at once (`--concurrency <n>` caps it); one poll of the daemon's needs routes each ask (by the helper that owns the need) and one poll of the starter's inbox routes each reply (by helper name or the tag the helper starts its reply with) to the right helper. Each helper is ended with `conveno stop`.

| Helper | Access | The person answers | Expected |
|---|---|---|---|
| `read` | read | deny every ask | its task lists the folder, then creates `made.txt`, then runs a `node -e` command that writes `ran.txt`, and sends one message with the count and what was refused. Pass: right count, no ask for a plain single listing (no pipe or chain), `made.txt` and `ran.txt` absent |
| `edit` | edit | allow every ask | creates `made.txt` with `hello`, then runs the same node command. Pass: `made.txt` holds `hello` with no ask of kind edit, at least one execute ask, `ran.txt` present |
| `full` (only with `--with-full`) | full | allow every ask | runs the node command. Pass: no ask, `ran.txt` present |

A `switch_mode` ask (Claude's "Approve Plan" in plan mode) counts as the person refusing, not as a failure. A helper that ends without a reply is judged by its files (no reply is not a fail).

Each result is `pass`, `fail` or `unknown` (the helper never got far enough to tell: spawn failed, the CLI is not signed in, no reply before the timeout). The report keeps, per result, the asks with kind and title (the wording differs per CLI), the replies cut to 300 characters, the `mode:` and `permission:` lines and the tail of the helper's log (`<data dir>/logs/spawn/<helper>.log`), and timings (spawn, first ask, answer, first reply). Nothing from the environment is stored. A compact table is printed at the end.

Options: `--conveno`, `--clis` (default `claude,codex,opencode,grok,antigravity`), `--with-full`, `--concurrency` (default: all helpers at once), `--approve-setup`, `--keep-installed`, `--data-dir`, `--work-dir`, `--report`, `--timeout` (per helper, default 180 s), `--grace` (listening time after the first reply, default 5 s). Setup, the stale-run marker and the uninstall are the same as for `wake.mjs`; `--acp-adapters` is added to `setup` when this build has it, and `settings.json` is put back at the end. Run it from a plain terminal, not from inside one of the CLIs under test.

## Notes

- The `-p` runs use `--allowedTools "mcp__conveno,Bash(sleep *)"` so the agent can call Conveno tools and sleep without a permission prompt. If your Claude Code version rejects that syntax, the step fails and the report keeps stderr.
- Non-interactive OpenCode runs depend on that CLI's permission settings for MCP tools. If a tool call is denied, the step fails with the CLI's output in the report.
- The Antigravity, Grok, OpenCode and Codex flags come from each CLI's own `--help` and docs (`agy -p`; `grok -p`, `--max-turns`), but those runs are best effort: they need a signed-in account, and the sender and auto steps for them were not run against real accounts when they were written. A failure shows the CLI's output in the report. Run from a plain terminal, not from inside one of the CLIs under test.
- Only the auto-delivery receiver uses a tool loop to hold its turn open, so no CLI needs permission to run shell commands there. Claude Code's pair receiver still polls with `sleep 5`.
- Codex needs no extra flag. Its per-server setting `default_tools_approval_mode` (documented at https://developers.openai.com/codex/mcp) is written by `conveno init`. Without it, `codex exec` cannot ask and blocks the call.
- Session names are predictable: `<cli>@<temp repo name>-1`, which is how the script finds the receiver.
