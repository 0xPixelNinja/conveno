#!/usr/bin/env node
// Interactive idle-wake check for a developer's machine. Plain Node (>= 24), no dependencies.
// run.mjs only runs the CLIs one-shot, so a session that sits idle and must be woken is never
// tested there. This script starts each real CLI interactively in a real terminal (tmux on
// Linux and macOS, a console window on Windows) with a first prompt, waits until its Conveno
// session is idle, then sends it two messages and times each wake. See README.md.
//
// Runs on the REAL home directory, because the real CLIs need your logins. It changes CLI config
// through `conveno setup` and a trusted-folder entry per CLI for its test folder, both undone at
// the end. No key is pressed in a CLI after launch.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { trustConvenoHooks, untrustHooks } from "../../adapters/codex/src/trust.ts";
import { planSpawn, resolveWindowsCommand } from "../../core/src/win-spawn.ts";
import { BIN, CLI_IDS, LABEL, parseCliList } from "./clis.ts";
import {
  cleanupStale,
  markerPath,
  readMarker,
  removeMarker,
  restoreSettings,
  writeMarker,
} from "./marker.ts";
import { startProbe } from "./probe.ts";
import {
  hookOutliers,
  interactiveCommand,
  parseHookLog,
  parseSessionTable,
  secs,
  summarizeHooks,
} from "./wake.ts";

const USAGE = `Usage: node wake.mjs [options]

  --conveno <cmd>       How to run conveno (default: conveno). A .js path runs through this Node.
  --parallel            Run the CLIs' wake steps at the same time
  --clis <list>         Comma list from claude,opencode,codex,copilot,antigravity (or agy),grok
                        (default: every installed one)
  --approve-setup       Approve "conveno setup --yes". Without a terminal the script prints the
                        plan and stops (exit code 2) unless this is set.
  --keep-installed      Do not run "conveno uninstall" at the end
  --data-dir <dir>      Conveno data dir (default: the platform default)
  --work-dir <dir>      Where the test folders and the hook timing log go (default: a temp dir)
  --report <file>       JSON report path (default: ./wake-report.json)
  --start-timeout <s>   CLI start until its session shows up (default: 150)
  --turn-timeout <s>    First prompt until the session is idle (default: 240)
  --wake-timeout <s>    A message until the session shows busy (default: 60)
  --round-timeout <s>   A message until the reply and idle (default: 180)
  --wake-limit <ms>     A wake slower than this (send to busy) fails (default: 15000)
  --help
`;

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
if (flag("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const IS_WIN = process.platform === "win32";
const CONVENO = opt("--conveno", "conveno");
const REPORT = resolve(opt("--report", join(process.cwd(), "wake-report.json")));
const START_MS = Number(opt("--start-timeout", "150")) * 1000;
const TURN_MS = Number(opt("--turn-timeout", "240")) * 1000;
const WAKE_MS = Number(opt("--wake-timeout", "60")) * 1000;
const ROUND_MS = Number(opt("--round-timeout", "180")) * 1000;
const WAKE_LIMIT_MS = Number(opt("--wake-limit", "15000"));
const NONCE = `wk${randomBytes(3).toString("hex")}`;
const CONVENO_IS_SCRIPT = /\.(c|m)?js$/i.test(CONVENO);
const CONVENO_BIN = CONVENO_IS_SCRIPT ? process.execPath : CONVENO;
const CONVENO_PREFIX = CONVENO_IS_SCRIPT ? [resolve(CONVENO)] : [];
const WORK = resolve(opt("--work-dir", mkdtempSync(join(tmpdir(), "cvn-wake-"))));
mkdirSync(WORK, { recursive: true });
const HOOK_LOG = join(WORK, "hook-timing.log");
const TMUX = ["-L", `cvnwake${NONCE}`];

function dataDir() {
  const given = opt("--data-dir");
  if (given) return given;
  const home = homedir();
  if (IS_WIN) return join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "conveno");
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "conveno");
  const xdg = process.env.XDG_DATA_HOME;
  return join(xdg?.startsWith("/") ? xdg : join(home, ".local", "share"), "conveno");
}

/* ---------- report and steps ---------- */

const steps = [];
const report = {
  nonce: NONCE,
  startedAt: new Date().toISOString(),
  platform: `${process.platform} ${process.arch}`,
  node: process.version,
  conveno: CONVENO,
  workDir: WORK,
  steps,
  hookTimings: {},
  summary: {},
};

function save() {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    pass: steps.filter((s) => s.status === "pass").length,
    fail: steps.filter((s) => s.status === "fail").length,
    skip: steps.filter((s) => s.status === "skip").length,
  };
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
}

class SkipStep extends Error {}

async function step(id, title, fn) {
  const t0 = Date.now();
  console.log(`\n== ${id}: ${title}`);
  const rec = { id, title, status: "pass", detail: "", ms: 0 };
  steps.push(rec);
  try {
    const r = await fn();
    if (r?.skip) {
      rec.status = "skip";
      rec.detail = r.skip;
    } else {
      rec.detail = r?.detail ?? "";
      if (r?.data !== undefined) rec.data = r.data;
    }
  } catch (e) {
    if (e instanceof SkipStep) {
      rec.status = "skip";
      rec.detail = e.message;
    } else {
      rec.status = "fail";
      if (e?.data !== undefined) rec.data = e.data;
      rec.detail = e instanceof Error ? e.message : String(e);
    }
  }
  rec.ms = Date.now() - t0;
  console.log(
    `   ${rec.status.toUpperCase()}${rec.detail ? `: ${rec.detail.split("\n")[0]}` : ""}`,
  );
  save();
  return rec;
}

/* ---------- helpers ---------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, cmdArgs, o = {}) {
  const plan = planSpawn(cmd, cmdArgs);
  const r = spawnSync(plan.file, plan.args, {
    encoding: "utf8",
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
    timeout: o.timeout ?? 60_000,
    cwd: o.cwd,
    input: o.input,
    windowsHide: true,
  });
  return {
    code: r.status ?? (r.error ? 127 : 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
    error: r.error?.message,
  };
}
const conveno = (...a) => run(CONVENO_BIN, [...CONVENO_PREFIX, ...a]);

async function ask(question) {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return answer;
}

/** Poll until `check` returns something truthy; null on timeout or when `giveUp()`. */
async function poll(check, ms, { every = 250, giveUp = () => false } = {}) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    if (giveUp()) return null;
    await sleep(every);
  }
  return null;
}

const tail = (text, n = 1500) => String(text).trim().slice(-n);

/** Read-only look at the daemon database for the token. */
function dbRows(needle) {
  const db = new DatabaseSync(join(dataDir(), "conveno.db"), { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT mb.session_id AS session_id, mb.state AS state
         FROM messages m LEFT JOIN mailbox mb ON mb.message_id = m.id
         WHERE m.json LIKE ?`,
      )
      .all(`%${needle}%`);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/* ---------- real terminals ---------- */

/** Windows: one process tree is ended with taskkill /T. Elsewhere: the pane's whole tree. */
function killPids(pids) {
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

function descendants(rootPid) {
  const r = spawnSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" });
  const kids = new Map();
  for (const line of (r.stdout ?? "").split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const all = [];
  const walk = (p) => {
    for (const k of kids.get(p) ?? []) {
      all.push(k);
      walk(k);
    }
  };
  walk(rootPid);
  return all;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Variables of an enclosing Claude Code session would taint the Claude Code under test. */
const taintedEnv = () =>
  Object.keys(process.env).filter((k) =>
    /^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK|CLAUDE_SESSION)/.test(k),
  );

/**
 * Start `bin args` in its own real terminal. Returns `{ capture, close, alive }`.
 * - Linux/macOS: a detached tmux session (its own pty). `capture` is the visible screen.
 * - Windows: a new console window (`start /wait`), which only exists in an interactive desktop
 *   session. `close` ends the tree with `taskkill /T`.
 */
function openTerminal({ name, cwd, bin, binArgs, env }) {
  if (!IS_WIN) {
    const unset = taintedEnv().flatMap((k) => ["-u", k]);
    const envArgs = Object.entries(env).map(([k, v]) => `${k}=${shq(v)}`);
    const line = ["exec", "env", ...unset, ...envArgs, shq(bin), ...binArgs.map(shq)].join(" ");
    const r = spawnSync(
      "tmux",
      [...TMUX, "new-session", "-d", "-s", name, "-x", "180", "-y", "50", "-c", cwd, line],
      { encoding: "utf8" },
    );
    if (r.status !== 0) throw new Error(`tmux new-session failed: ${r.stderr || r.error}`);
    const panePid = () =>
      Number(
        spawnSync("tmux", [...TMUX, "list-panes", "-t", name, "-F", "#{pane_pid}"], {
          encoding: "utf8",
        }).stdout.trim(),
      );
    const root = panePid();
    return {
      alive: () => spawnSync("tmux", [...TMUX, "has-session", "-t", name]).status === 0,
      capture: () =>
        spawnSync("tmux", [...TMUX, "capture-pane", "-p", "-t", name, "-S", "-60"], {
          encoding: "utf8",
        }).stdout,
      async close() {
        const pids = root ? [root, ...descendants(root)] : [];
        killPids(pids);
        spawnSync("tmux", [...TMUX, "kill-session", "-t", name]);
        await sleep(300);
        return pids.filter((p) => {
          try {
            process.kill(p, 0);
            return true;
          } catch {
            return false;
          }
        });
      },
    };
  }
  const full = resolveWindowsCommand(bin, process.env) ?? bin;
  const q = (s) => `"${s}"`;
  const line = `${q(full)} ${binArgs.map(q).join(" ")}`;
  // `start` hands a .cmd shim to a `cmd /K` with its quotes mangled: run the shim in an explicit cmd.
  const inner = /\.(cmd|bat)$/i.test(full)
    ? `start "cvn-${name}" /wait cmd.exe /d /s /c ${q(line)}`
    : `start "cvn-${name}" /wait ${line}`;
  const child = spawn("cmd.exe", ["/d", "/s", "/c", q(inner)], {
    cwd,
    env: { ...process.env, ...env },
    windowsVerbatimArguments: true,
    windowsHide: true,
    stdio: "ignore",
  });
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  return {
    alive: () => !exited,
    capture: () => (child.pid === undefined || exited ? "" : winConsoleText(child.pid)),
    async close() {
      if (child.pid !== undefined)
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          timeout: 15_000,
        });
      await sleep(500);
      return [];
    },
  };
}

/**
 * Windows: the text of a CLI's console window, read with the console API (attach to a process that
 * shares the window and read its screen buffer). The text is evidence of a stuck dialog; nothing
 * is sent to the window. Returns "" when no process of the tree has a readable console.
 */
const READ_CONSOLE_PS1 = `param([int]$TargetPid, [string]$Out)
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices; using System.Text;
public class Con {
  [DllImport("kernel32.dll")] public static extern bool FreeConsole();
  [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int n);
  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X; public short Y; }
  [StructLayout(LayoutKind.Sequential)] public struct SMALL_RECT { public short L,T,R,B; }
  [StructLayout(LayoutKind.Sequential)] public struct CSBI { public COORD size; public COORD cur; public short attr; public SMALL_RECT win; public COORD max; }
  [DllImport("kernel32.dll")] public static extern bool GetConsoleScreenBufferInfo(IntPtr h, out CSBI i);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool ReadConsoleOutputCharacter(IntPtr h, StringBuilder s, uint len, COORD c, out uint read);
}
"@
[Con]::FreeConsole() | Out-Null
if (-not [Con]::AttachConsole([uint32]$TargetPid)) { "attach failed" | Out-File $Out -Encoding utf8; exit }
$h = [Con]::GetStdHandle(-11)
$i = New-Object Con+CSBI
[Con]::GetConsoleScreenBufferInfo($h, [ref]$i) | Out-Null
$lines = @()
for ($y = 0; $y -lt $i.size.Y; $y++) {
  $sb = New-Object System.Text.StringBuilder 400
  $c = New-Object Con+COORD; $c.X = 0; $c.Y = $y
  $n = 0
  [Con]::ReadConsoleOutputCharacter($h, $sb, [uint32]$i.size.X, $c, [ref]$n) | Out-Null
  $t = $sb.ToString().TrimEnd(); if ($t) { $lines += $t }
}
[Con]::FreeConsole() | Out-Null
$lines | Out-File $Out -Encoding utf8
`;

function winConsoleText(rootPid) {
  const ps = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.ParentProcessId.ToString() }",
    ],
    { encoding: "utf8", windowsHide: true, timeout: 30_000 },
  );
  const kids = new Map();
  for (const line of (ps.stdout ?? "").split(/\r?\n/)) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const order = [];
  const walk = (p) => {
    for (const k of kids.get(p) ?? []) {
      order.push(k);
      walk(k);
    }
  };
  walk(rootPid);
  const tried = [];
  const script = join(WORK, "read-console.ps1");
  writeFileSync(script, READ_CONSOLE_PS1);
  const out = join(WORK, "console.txt");
  // Deepest processes first: the CLI, not the cmd.exe that started it.
  for (const pid of order.reverse()) {
    rmSync(out, { force: true });
    // Through cmd.exe with inherited handles: the console API needs the shell's own console
    // handles, which a PowerShell started with pipes does not have.
    spawnSync(
      "cmd.exe",
      [
        "/d",
        "/s",
        "/c",
        `"powershell -NoProfile -ExecutionPolicy Bypass -File "${script}" -TargetPid ${pid} -Out "${out}""`,
      ],
      { windowsHide: true, stdio: "inherit", windowsVerbatimArguments: true, timeout: 30_000 },
    );
    const text = existsSync(out) ? readFileSync(out, "utf8") : "";
    tried.push(`${pid}:${text.trim().slice(0, 30) || "no output"}`);
    // The right edge of a ConPTY screen can hold one stray character per row.
    const rows = text
      .split(/\r?\n/)
      .map((l) =>
        l
          .replace(/^[\uFEFF\uFFFD]+/, "")
          .replace(/\s{3,}\S$/, "")
          .trimEnd(),
      )
      .filter((l) => l.trim() !== "");
    if (rows.length > 0 && !/^\uFEFF?attach failed/.test(text.trim())) return rows.join("\n");
  }
  return `(no readable console; tried ${tried.join(", ") || `no process under ${rootPid}`})`;
}

/* ---------- pre-trusting the test folder ---------- */

const readJson = (p, fallback) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return fallback;
  }
};
const writeJson = (p, v) => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
};

/**
 * Mark one folder as trusted in the CLI's own documented place, so its trust prompt does not
 * block a launch that has no keystrokes. Never the "skip all permissions" flags. Returns an undo.
 * - Claude Code: `~/.claude.json` projects["<path>"].hasTrustDialogAccepted.
 * - Codex: `[projects.'<path>'] trust_level = "trusted"` in `~/.codex/config.toml`.
 * - Antigravity: `trustedWorkspaces` in `~/.gemini/antigravity-cli/settings.json`.
 * - Copilot: `trustedFolders` in `~/.copilot/config.json`.
 */
function trustFolder(cli, dir) {
  const home = homedir();
  const slash = dir.replace(/\\/g, "/");
  switch (cli) {
    case "claude": {
      const file = join(home, ".claude.json");
      const j = readJson(file, null);
      if (!j) return () => undefined;
      const keys = [...new Set([dir, slash])];
      // A machine that never ran Claude Code interactively (a gateway, a service account) would
      // show the first-run wizard, which needs keys. Mark it done for the run, then put it back.
      const hadOnboarding = Object.hasOwn(j, "hasCompletedOnboarding");
      if (!hadOnboarding) j.hasCompletedOnboarding = true;
      j.projects ??= {};
      for (const k of keys)
        j.projects[k] = { ...(j.projects[k] ?? {}), hasTrustDialogAccepted: true };
      writeJson(file, j);
      return () => {
        const c = readJson(file, null);
        if (!c) return;
        if (!hadOnboarding) delete c.hasCompletedOnboarding;
        for (const k of keys) delete c.projects?.[k];
        writeJson(file, c);
      };
    }
    case "codex": {
      const file = join(home, ".codex", "config.toml");
      const block = `\n[projects.'${dir}']\ntrust_level = "trusted"\n`;
      const before = existsSync(file) ? readFileSync(file, "utf8") : "";
      writeFileSync(file, before + block);
      return () => {
        const now = existsSync(file) ? readFileSync(file, "utf8") : "";
        writeFileSync(file, now.replace(block, ""));
      };
    }
    case "antigravity": {
      const file = join(home, ".gemini", "antigravity-cli", "settings.json");
      const j = readJson(file, {});
      const before = JSON.stringify(j);
      j.trustedWorkspaces = [...new Set([...(j.trustedWorkspaces ?? []), dir])];
      // agy asks the user once to run Conveno's relay (the background command that wakes an idle
      // conversation), and a person's one approval is the only keystroke in a real use. A launch
      // with no keystrokes needs it allowed for exactly that command line, as earlier Conveno
      // versions did. Nothing else is allowed, and the rule is removed afterwards.
      const rules = join(home, ".gemini", "config", "plugins", "conveno", "rules", "conveno.md");
      const relay = existsSync(rules)
        ? /`([^`\n]*agy-relay)`/.exec(readFileSync(rules, "utf8"))?.[1]
        : undefined;
      const rule = relay ? `command(${relay})` : undefined;
      if (rule) {
        j.permissions ??= {};
        j.permissions.allow = [...new Set([...(j.permissions.allow ?? []), rule])];
      }
      writeJson(file, j);
      return () => {
        const c = readJson(file, {});
        c.trustedWorkspaces = (c.trustedWorkspaces ?? []).filter((p) => p !== dir);
        if (rule && c.permissions?.allow)
          c.permissions.allow = c.permissions.allow.filter((r) => r !== rule);
        if (before === "{}") return;
        writeJson(file, c);
      };
    }
    case "copilot": {
      // config.json starts with `//` comment lines and holds `trustedFolders`. Subfolders of a
      // trusted folder are trusted (`copilot help permissions`).
      const file = join(home, ".copilot", "config.json");
      if (!existsSync(file)) return () => undefined;
      const split = (text) => {
        const lines = text.split(/\r?\n/);
        const body = lines.findIndex((l) => !l.trimStart().startsWith("//"));
        return {
          head: lines.slice(0, body).join("\n"),
          json: JSON.parse(lines.slice(body).join("\n")),
        };
      };
      const write = (head, json) =>
        writeFileSync(file, `${head ? `${head}\n` : ""}${JSON.stringify(json, null, 2)}\n`);
      const { head, json } = split(readFileSync(file, "utf8"));
      const had = Array.isArray(json.trustedFolders) ? json.trustedFolders : undefined;
      json.trustedFolders = [...new Set([...(had ?? []), dir])];
      write(head, json);
      return () => {
        const c = split(readFileSync(file, "utf8"));
        c.json.trustedFolders = (c.json.trustedFolders ?? []).filter((p) => p !== dir);
        if (had === undefined && c.json.trustedFolders.length === 0) delete c.json.trustedFolders;
        write(c.head, c.json);
      };
    }
    default:
      return () => undefined;
  }
}

/* ---------- the probe: a scripted session that lists, receives and sends without a model ---------- */

let probe;
let probeName = "";
const probeInbox = [];

async function getProbe() {
  if (probe) return probe;
  const repo = join(WORK, `probe-${NONCE}`);
  mkdirSync(repo, { recursive: true });
  run("git", ["init", "-q", repo]);
  const plan = planSpawn(CONVENO_BIN, [...CONVENO_PREFIX, "mcp", "--cli", "cursor"]);
  probe = await startProbe({
    file: plan.file,
    args: plan.args,
    cwd: repo,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  });
  const me = await probe.call("whoami");
  if (me.isError) throw new Error(`probe whoami failed: ${me.text.slice(0, 300)}`);
  probeName = /\b(cursor@\S+)/.exec(me.text)?.[1]?.replace(/[.,;)]+$/, "") ?? "";
  if (!probeName) throw new Error(`probe whoami has no session name: ${me.text.slice(0, 300)}`);
  return probe;
}

/** One `list_sessions` call, parsed. */
async function listed() {
  const r = await (await getProbe()).call("list_sessions");
  return parseSessionTable(r.text);
}

/** New messages for the probe, appended to `probeInbox`. */
async function drainInbox() {
  const r = await (await getProbe()).call("inbox");
  if (!r.isError && !/^No new messages/.test(r.text))
    probeInbox.push({ at: Date.now(), text: r.text });
}
const inboxHas = (token) => probeInbox.some((m) => m.text.includes(token));

/* ---------- one CLI ---------- */

const firstPrompt = (token) =>
  `Use the conveno MCP tool named send to send the exact text READY-${token} to the session named ${probeName}. ` +
  `Then reply with the single word ready and stop. ` +
  `Later, when a message arrives in this conversation that contains WAKE-${token}-N, where N is a number, ` +
  `use the conveno send tool to send the exact text ACK-${token}-N to the session named ${probeName}, then reply with the word done and stop.`;

const unavailable = new Map();

async function wakeCli(cli) {
  const tag = cli.slice(0, 2);
  const repo = join(WORK, `wake-${tag}-${NONCE}`);
  mkdirSync(repo, { recursive: true });
  run("git", ["init", "-q", repo]);
  const repoBase = repo.split(/[\\/]/).pop();
  const token = `${NONCE}${tag}`;
  await getProbe();

  let undoTrust = trustFolder(cli, repo);
  if (cli === "codex") {
    // Codex runs Conveno's hooks only after they are reviewed and trusted (/hooks). Do the same
    // for those hooks only, through Codex's own app-server.
    const plan = planSpawn(BIN.codex, ["app-server"]);
    const keys = await trustConvenoHooks(plan.file, plan.args, repo, plan.windowsVerbatimArguments);
    const file = join(homedir(), ".codex", "config.toml");
    const undoFolder = undoTrust;
    undoTrust = () => {
      undoFolder();
      if (keys.length) writeFileSync(file, untrustHooks(readFileSync(file, "utf8"), keys));
    };
    console.log(`   trusted ${keys.length} Conveno hook(s) in Codex`);
  }
  const logFrom = existsSync(HOOK_LOG) ? readFileSync(HOOK_LOG, "utf8").length : 0;
  const [bin, binArgs] = interactiveCommand(cli, firstPrompt(token), repo, HOOK_LOG);
  const t0 = Date.now();
  const since = () => Date.now() - t0;
  const data = { session: null, phases: {}, rounds: [] };
  let term;
  let name = "";
  // The status word each time it changes, with the time since launch: shows whether the CLI's
  // hooks ever marked it busy during the first turn.
  data.timeline = [];
  const status = async () => {
    const st = (await listed()).find((s) => s.repo === repoBase)?.status;
    if (data.timeline.at(-1)?.[1] !== st) data.timeline.push([since(), st]);
    return st;
  };
  const fail = (why) => {
    data.screen = tail(term?.capture() ?? "", 2500);
    return Object.assign(new Error(why), { data });
  };

  try {
    term = openTerminal({
      name: `wake-${cli}`,
      cwd: repo,
      bin,
      binArgs,
      env: { CONVENO_HOOK_TIMING_LOG: HOOK_LOG },
    });
    console.log(`   started ${bin} in ${repo}`);

    // 1. The session registers.
    const seen = await poll(async () => (await status()) !== undefined, START_MS, {
      every: 500,
      giveUp: () => !term.alive(),
    });
    if (!seen) {
      throw fail(
        term.alive()
          ? `no Conveno session for ${LABEL[cli]} within ${START_MS / 1000} s of launch (stuck on a prompt, not signed in, or no Conveno registration)`
          : `${LABEL[cli]} exited before it registered a Conveno session`,
      );
    }
    name = (await listed()).find((s) => s.repo === repoBase)?.name ?? "";
    data.session = name;
    data.phases.registeredMs = since();

    // 2. The first turn runs (READY reaches the probe) and the session is idle.
    const ready = await poll(
      async () => {
        await status();
        await drainInbox();
        return inboxHas(`READY-${token}`);
      },
      TURN_MS,
      { every: 500, giveUp: () => !term.alive() },
    );
    data.phases.readyMs = ready ? since() : null;
    if (!ready)
      throw fail(
        `${name} registered but its first prompt never sent READY-${token} to ${probeName} (a permission or trust prompt, or the model ignored the prompt)`,
      );
    let idleRun = 0;
    const idle = await poll(
      async () => {
        idleRun = (await status()) === "idle" ? idleRun + 1 : 0;
        return idleRun >= 3;
      },
      TURN_MS,
      { every: 500, giveUp: () => !term.alive() },
    );
    data.phases.idleMs = idle ? since() : null;
    if (!idle) throw fail(`${name} never went idle after its first turn (status stayed busy)`);
    console.log(
      `   ${name}: registered ${secs(data.phases.registeredMs)}, ready ${secs(data.phases.readyMs)}, idle ${secs(data.phases.idleMs)}`,
    );
    await sleep(1500);

    // 3. Two wakes.
    const problems = [];
    for (const n of [1, 2]) {
      const wake = `WAKE-${token}-${n}`;
      const ack = `ACK-${token}-${n}`;
      const text = `${wake} please reply as the standing instruction says`;
      const round = { n };
      data.rounds.push(round);
      const r0 = Date.now();
      const sent = conveno("send", name, text);
      round.sendExit = sent.code;
      round.sendMs = Date.now() - r0;
      if (sent.code !== 0) {
        problems.push(
          `round ${n}: conveno send failed (${sent.code}): ${(sent.err || sent.out).slice(0, 200)}`,
        );
        break;
      }
      const rel = () => Date.now() - r0;
      let idleSince;
      const deadline = r0 + ROUND_MS;
      // Done when the reply is in and the session is idle again. A session that never reports
      // busy is given a few seconds after its reply, then judged on what was seen.
      const settled = () =>
        round.replyMs !== undefined &&
        (round.idleMs !== undefined ||
          (round.busyMs === undefined && rel() - round.replyMs > 4000));
      while (Date.now() < deadline && !settled()) {
        if (!term.alive()) {
          problems.push(`round ${n}: the CLI exited`);
          break;
        }
        const st = await status();
        if (st === "busy" && round.busyMs === undefined) round.busyMs = rel();
        if (round.deliveredMs === undefined) {
          const rows = dbRows(wake);
          round.dbStates = rows.map((x) => x.state);
          if (rows.some((x) => ["delivered", "read", "acked"].includes(x.state)))
            round.deliveredMs = rel();
        }
        if (round.replyMs === undefined) {
          await drainInbox();
          if (inboxHas(ack)) round.replyMs = rel();
        }
        if (round.busyMs !== undefined && round.idleMs === undefined) {
          // Idle counts once it has held for 1.5 s. A shorter idle spell between busy ones is a
          // flicker: the status said idle while the turn was only starting or still running.
          if (st === "idle") {
            idleSince ??= Date.now();
            if (Date.now() - idleSince >= 1500) round.idleMs = idleSince - r0;
          } else if (st === "busy" && idleSince !== undefined) {
            round.flickers = (round.flickers ?? 0) + 1;
            round.flickerMs = [...(round.flickerMs ?? []), Date.now() - idleSince];
            idleSince = undefined;
          }
        }
        // Nothing at all happened to the message: it did not wake the session.
        if (
          rel() > WAKE_MS &&
          round.busyMs === undefined &&
          round.deliveredMs === undefined &&
          round.replyMs === undefined
        )
          break;
        await sleep(120);
      }
      round.dbStates = dbRows(wake).map((x) => x.state);
      if (round.busyMs === undefined) {
        problems.push(
          round.replyMs === undefined
            ? `round ${n}: no sign of a wake within ${WAKE_MS / 1000} s of the message (never showed busy, no reply; db states: ${round.dbStates.join(",") || "none"})`
            : `round ${n}: the agent woke and replied (${secs(round.replyMs)}) but the session never showed busy`,
        );
      } else if (round.busyMs > WAKE_LIMIT_MS) {
        problems.push(`round ${n}: woke after ${secs(round.busyMs)}, over ${WAKE_LIMIT_MS} ms`);
      }
      if (round.deliveredMs === undefined)
        problems.push(
          `round ${n}: message never left queued (states: ${round.dbStates.join(",")})`,
        );
      if (round.replyMs === undefined)
        problems.push(
          `round ${n}: no ${ack} reached ${probeName}: the agent did not show it saw the text`,
        );
      if (round.busyMs !== undefined && round.idleMs === undefined)
        problems.push(`round ${n}: the session did not go back to idle`);
      else if (round.replyMs !== undefined && round.idleMs < round.replyMs - 1000)
        problems.push(
          `round ${n}: idle came before the reply (${round.idleMs} < ${round.replyMs})`,
        );
      console.log(
        `   wake ${n}: busy ${secs(round.busyMs)}, delivered ${secs(round.deliveredMs)}, reply ${secs(round.replyMs)}, idle ${secs(round.idleMs)}${round.flickers ? `, ${round.flickers} idle flicker(s) of ${round.flickerMs.join("/")} ms` : ""}`,
      );
      // Without any sign of a wake there is nothing to repeat.
      if (round.busyMs === undefined && round.replyMs === undefined) break;
      await sleep(1000);
    }

    // 4. Hook timing for this CLI.
    const logText = existsSync(HOOK_LOG) ? readFileSync(HOOK_LOG, "utf8").slice(logFrom) : "";
    const hooks = parseHookLog(logText).filter((h) => h.cli === cli);
    data.hooks = summarizeHooks(hooks);
    data.hookOutliers = hookOutliers(hooks);
    report.hookTimings[cli] = { summary: data.hooks, outliers: data.hookOutliers };
    if (hooks.length === 0)
      problems.push("the timing log has no hook runs for this CLI (its hooks never ran conveno)");
    const over = hooks.filter((h) => h.timedOut);
    if (over.length)
      problems.push(
        `${over.length} hook run(s) went past the limit: ${over.map((h) => `${h.event} ${h.ms} ms`).join(", ")}`,
      );

    if (problems.length) throw fail(problems.join("; "));
    const r = data.rounds;
    return {
      detail: `${name}: wake1 busy ${secs(r[0]?.busyMs)} idle ${secs(r[0]?.idleMs)}; wake2 busy ${secs(r[1]?.busyMs)} idle ${secs(r[1]?.idleMs)}`,
      data,
    };
  } finally {
    // Close the CLI and its whole tree, then wait until its session is offline.
    const left = term ? await term.close() : [];
    data.leftover = left;
    const gone = await poll(async () => (await status()) === undefined, 90_000, {
      every: 2000,
    }).catch(() => null);
    data.offline = gone === true;
    try {
      undoTrust();
    } catch (e) {
      data.trustUndoError = String(e);
    }
    if (!data.offline) console.log(`   WARNING ${name || repoBase} still online 90 s after close`);
  }
}

/* ---------- the run ---------- */

console.log(`Conveno interactive wake check. Nonce ${NONCE}. Report: ${REPORT}`);
console.log(`Work dir: ${WORK}`);
console.log("This runs on your real home directory and real CLI logins.");

const MARKER = markerPath(dataDir());
const SETTINGS_FILE = join(dataDir(), "settings.json");

const pre = await step("prereq", "Check Node, conveno, terminal and the installed CLIs", () => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24) throw new Error(`Node ${process.version} is too old. Install Node 24 or newer.`);
  const v = conveno("--version");
  if (v.code !== 0) throw new Error(`"${CONVENO} --version" failed (${v.error ?? v.err}).`);
  if (!IS_WIN && spawnSync("tmux", ["-V"]).status !== 0)
    throw new Error("tmux is needed to give each CLI a real terminal.");
  const found = {};
  for (const c of CLI_IDS) {
    const r = run(BIN[c], ["--version"]);
    found[c] = r.code === 0 ? r.out.split("\n")[0] : null;
  }
  const listed = opt("--clis");
  const wanted = listed ? parseCliList(listed) : undefined;
  if (wanted?.unknown.length)
    throw new Error(`Unknown CLI in --clis: ${wanted.unknown.join(", ")}`);
  for (const c of CLI_IDS) {
    if (!found[c]) unavailable.set(c, `${LABEL[c]} is not installed (${BIN[c]} --version failed)`);
    else if (wanted && !wanted.ids.includes(c)) unavailable.set(c, `${LABEL[c]} is not in --clis`);
  }
  const targets = CLI_IDS.filter((c) => !unavailable.has(c));
  return {
    detail: `conveno ${v.out}; ${IS_WIN ? "console windows" : "tmux"}; using ${targets.join(", ") || "none"}`,
    data: { conveno: v.out, found, targets, leftOut: Object.fromEntries(unavailable) },
  };
});
if (pre.status === "fail") {
  save();
  console.error(`\nStopping: ${pre.detail}`);
  process.exit(1);
}
const targets = CLI_IDS.filter((c) => !unavailable.has(c));
if (targets.length === 0) {
  save();
  console.log("\nNothing to test.");
  process.exit(0);
}

if (readMarker(MARKER).kind !== "none") {
  let outcome = "none";
  await step("stale-cleanup", "Clean up after an earlier interrupted run", async () => {
    outcome = await cleanupStale({
      markerFile: MARKER,
      settingsFile: SETTINGS_FILE,
      conveno: (...a) => conveno(...a),
      approved: flag("--approve-setup"),
      ask,
      log: console.log,
    });
    if (outcome === "failed") throw new Error("cleanup of the earlier run failed");
    if (outcome !== "cleaned") return { skip: `earlier run not cleaned up (${outcome})` };
    return { detail: "cleaned up the earlier run" };
  });
  if (outcome !== "cleaned") {
    save();
    process.exit(outcome === "failed" ? 1 : 2);
  }
}

console.log("\n--- PLAN (nothing has been changed yet) ---");
console.log(
  `1. conveno setup --yes --cli ${targets.join(",")}   (edits the CLIs' config; conveno backs up each file first)`,
);
console.log(
  "2. Per CLI: trust one temporary folder, start the CLI interactively there with a first prompt, wait until idle,",
);
console.log(
  "   send two messages with `conveno send`, time each wake, then close the CLI and its process tree.",
);
console.log("3. Hook run times go to a log (CONVENO_HOOK_TIMING_LOG) and into the report.");
console.log(
  `4. ${flag("--keep-installed") ? "Leave Conveno installed." : "conveno daemon stop, conveno uninstall --yes, undo the trusted-folder entries."}`,
);
let approved = flag("--approve-setup");
if (!approved) {
  const a = await ask("Apply these changes to your real configuration? [y/N] ");
  if (a === null) {
    save();
    console.error("\nNo terminal and no --approve-setup. Review the plan, then re-run with it.");
    process.exit(2);
  }
  approved = a === "y" || a === "yes";
}
if (!approved) {
  console.log("Not approved. Nothing was changed.");
  process.exit(2);
}

let setupAttempted = false;
const settingsBefore = existsSync(SETTINGS_FILE) ? readFileSync(SETTINGS_FILE, "utf8") : null;
try {
  setupAttempted = true;
  if (!flag("--keep-installed")) {
    writeMarker(MARKER, {
      nonce: NONCE,
      pid: process.pid,
      startedAt: report.startedAt,
      platform: report.platform,
      targets,
      conveno: CONVENO,
      settingsBefore,
    });
  }
  await step("setup", "conveno setup --yes", () => {
    // Copilot's idle wake is an opt-in extra (it turns on Copilot's experimental mode): without it
    // there is no idle wake to test.
    const accept = targets.includes("copilot") ? ["--accept", "copilot-idle-wake"] : [];
    const r = conveno("setup", "--yes", "--cli", targets.join(","), ...accept);
    if (r.code !== 0) throw new Error(`setup failed (${r.code}): ${r.err || r.out}`.slice(0, 600));
    return { detail: "applied", data: { output: r.out.slice(0, 2000) } };
  });

  await step("daemon", "daemon starts", () => {
    const before = conveno("daemon", "status");
    const r = conveno("daemon", "start");
    const s = conveno("daemon", "status");
    if (s.code !== 0)
      throw new Error(`daemon status exited ${s.code}: ${(s.err || s.out).slice(0, 300)}`);
    return {
      detail: s.out.split("\n")[0],
      data: { before: before.out, start: r.out, status: s.out },
    };
  });

  await step("probe", "scripted receiver session starts", async () => {
    await getProbe();
    return { detail: probeName };
  });

  const wakeStep = (cli) =>
    step(`wake-${cli}`, `${LABEL[cli]} idle session wakes on a message, twice`, () =>
      wakeCli(cli),
    );
  const wakeTargets = CLI_IDS.filter((cli) => targets.includes(cli));
  // --parallel: every CLI at once (each has its own folder, token and session); timings get noisier.
  if (flag("--parallel")) await Promise.all(wakeTargets.map(wakeStep));
  else for (const cli of wakeTargets) await wakeStep(cli);

  await probe?.close().catch(() => undefined);
  probe = undefined;
  await step("liveness", "no test session stays online", async () => {
    const stale = () =>
      conveno("status")
        .out.split("\n")
        .filter((l) => l.includes(`-${NONCE}`) && /idle|busy|working|waiting/i.test(l));
    const gone = await poll(() => stale().length === 0, 90_000, { every: 3000 });
    if (!gone) throw new Error(`sessions still shown online:\n${stale().join("\n")}`);
  });
} finally {
  await probe?.close().catch(() => undefined);
  if (setupAttempted && !flag("--keep-installed")) {
    await step(
      "uninstall",
      "daemon stop, conveno uninstall --yes, then nothing of Conveno is left",
      () => {
        const stop = conveno("daemon", "stop");
        const r = conveno("uninstall", "--yes");
        if (r.code !== 0)
          throw new Error(`uninstall failed (${r.code}): ${(r.err || r.out).slice(0, 500)}`);
        if (settingsBefore !== null) restoreSettings(SETTINGS_FILE, settingsBefore);
        removeMarker(MARKER);
        const d = conveno("doctor", "--cli", targets.join(","));
        return {
          detail: "uninstalled",
          data: {
            daemonStop: stop.out.slice(0, 300),
            uninstall: r.out.slice(0, 2000),
            doctor: d.out.slice(0, 2000),
          },
        };
      },
    );
  }
  save();
}

// Hook timing across the whole run: the slowest runs, so a hook near its limit shows up.
console.log("\nHook timing (slowest per CLI and event):");
for (const [cli, h] of Object.entries(report.hookTimings)) {
  for (const s of h.summary.slice(0, 3)) {
    console.log(
      `  ${cli} ${s.event}: ${s.runs} runs, max ${s.maxMs} ms (process ${s.maxProcMs} ms), ${s.timeouts} over the limit`,
    );
  }
}
const bad = steps.filter((s) => s.status === "fail");
console.log(
  `\nDone: ${report.summary.pass} passed, ${report.summary.fail} failed, ${report.summary.skip} skipped. Report: ${REPORT}`,
);
for (const s of steps.filter((x) => x.status === "skip"))
  console.log(`  skip ${s.id}: ${s.detail.split("\n")[0]}`);
for (const s of bad) console.log(`  FAIL ${s.id}: ${s.detail.split("\n")[0]}`);
process.exit(bad.length ? 1 : 0);
