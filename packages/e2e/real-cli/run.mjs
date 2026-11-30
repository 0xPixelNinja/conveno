#!/usr/bin/env node
// Real-CLI check for a developer's machine. Plain Node (>= 24), no dependencies.
// Runs on the REAL home directory, because the real CLIs need your logins.
// It prints what it will change and does not apply anything without approval.
// See README.md in this folder. Results go to a JSON report.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
// One resolver for the CLI and this script. Node strips the types from this file.
import { planSpawn } from "../../core/src/win-spawn.ts";
import {
  ABORT_ON,
  BIN,
  blockedReason,
  CLI_IDS,
  LABEL,
  oneShot,
  parseCliList,
  replyText,
  signedOutReason,
  splitList,
  stepMatches,
  traceText,
  unknownStepEntries,
} from "./clis.ts";
import {
  cleanupStale,
  forgetArgs,
  markerPath,
  readMarker,
  removeMarker,
  restoreSettings,
  writeMarker,
} from "./marker.ts";
import { startProbe } from "./probe.ts";

const USAGE = `Usage: node run.mjs [options]

  --conveno <cmd>      How to run conveno (default: conveno)
  --clis <list>        Comma list from claude,opencode,codex,copilot,antigravity (or agy),grok
                       (default: every installed one that is signed in)
  --steps <list>       Run only these pair, auto and ACP steps (setup, init, doctor and the cleanup
                       always run). An entry is a step id (pair-copilot-claude), a group (pair, auto,
                       acp) or a CLI name (copilot: its pair and auto steps).
  --skip <list>        Leave these steps out. Same entries as --steps.
  --no-auto            Skip the auto-delivery steps
  --no-acp             Skip the ACP worker steps (and do not ask init for the ACP adapters)
  --approve-init       Approve "conveno init --yes" for the CLIs above. Without a terminal,
                       the script prints the plan and stops (exit code 2) unless this is set.
  --keep-installed     Do not run "conveno uninstall" at the end (default: uninstall)
  --manual             Also walk through the interactive two-terminal check
  --data-dir <dir>     Conveno data dir (default: the platform default)
  --report <file>      JSON report path (default: ./real-cli-report.json)
  --timeout <sec>      Per agent run (default: 300)
  --step-timeout <sec> Cap for one whole step (default: 900; ACP worker steps: 1500)
  --print-manual       Print the interactive prompts and exit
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

const STEPS_ONLY = splitList(opt("--steps"));
const STEPS_SKIP = splitList(opt("--skip"));
/** Is this pair, auto or ACP step wanted? Setup and cleanup steps always run. */
const selected = (id) =>
  (STEPS_ONLY.length === 0 || STEPS_ONLY.some((e) => stepMatches(e, id))) &&
  !STEPS_SKIP.some((e) => stepMatches(e, id));

const CONVENO = opt("--conveno", "conveno");
const REPORT = opt("--report", join(process.cwd(), "real-cli-report.json"));
const TIMEOUT_MS = Number(opt("--timeout", "300")) * 1000;
const STEP_TIMEOUT_GIVEN = opt("--step-timeout") !== undefined;
const STEP_TIMEOUT_MS = Number(opt("--step-timeout", "900")) * 1000;
// A first ACP start fetches the adapter with npx and can take minutes.
const ACP_STEP_TIMEOUT_MS = STEP_TIMEOUT_GIVEN ? STEP_TIMEOUT_MS : 1500_000;
const ACP_SPAWN_TIMEOUT_MS = Math.min(ACP_STEP_TIMEOUT_MS, 480_000);
const NONCE = `cvn-${randomBytes(4).toString("hex")}`;
// `--conveno x.js` runs through this Node. A .js file handed to cmd.exe opens Windows Script Host.
const CONVENO_IS_SCRIPT = /\.(c|m)?js$/i.test(CONVENO);
const CONVENO_BIN = CONVENO_IS_SCRIPT ? process.execPath : CONVENO;
const CONVENO_PREFIX = CONVENO_IS_SCRIPT ? [resolve(CONVENO)] : [];

function dataDir() {
  const given = opt("--data-dir");
  if (given) return given;
  const home = homedir();
  if (process.platform === "win32") {
    return join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "conveno");
  }
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "conveno");
  const xdg = process.env.XDG_DATA_HOME;
  return join(xdg?.startsWith("/") ? xdg : join(home, ".local", "share"), "conveno");
}

/* ---------- prompts for the interactive check ---------- */

const manualPrompts = (self, other) => ({
  terminal1: [
    "Call the conveno whoami tool and tell me my session name.",
    "Call the conveno list_sessions tool and tell me who else is online.",
    `Use the conveno send tool to send "${NONCE} hello from terminal 1" to ${other}.`,
  ],
  terminal2: [
    "Call the conveno whoami tool and tell me my session name.",
    "Reply with the single word ok.",
    "Call the conveno inbox tool and quote the message you got, word for word.",
  ],
  expect: [
    `Terminal 1 whoami shows a name like ${self}.`,
    `Terminal 2, second prompt: on Claude Code the message from terminal 1 should already be in the agent's context before it calls inbox (hook delivery). Ask "what did the last message from another session say?" to see it.`,
    `Terminal 2, third prompt: inbox returns the framed message, including "not from the user".`,
  ],
});

if (flag("--print-manual")) {
  console.log(JSON.stringify(manualPrompts("claude@<repo-1>-1", "claude@<repo-2>-1"), null, 2));
  process.exit(0);
}

/* ---------- small helpers ---------- */

const steps = [];
const report = {
  nonce: NONCE,
  startedAt: new Date().toISOString(),
  platform: `${process.platform} ${process.arch}`,
  node: process.version,
  conveno: CONVENO,
  steps,
  summary: {},
};
const tmpDirs = [];

function save() {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    pass: steps.filter((s) => s.status === "pass").length,
    fail: steps.filter((s) => s.status === "fail").length,
    skip: steps.filter((s) => s.status === "skip").length,
  };
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);
}

/** Agent processes started by `runAsync` that have not exited. A step that times out ends them. */
const liveChildren = new Set();

/**
 * End a process and everything it started. A plain kill on Windows ends only the root: the
 * `conveno mcp` servers and `sleep` calls under a CLI stay alive, and a few of those on a small
 * machine can run it out of memory. `taskkill /T` ends the whole tree; elsewhere the child was
 * started as its own process group, so one signal to the group does it.
 */
function killTree(child) {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      timeout: 15_000,
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function stopLive() {
  for (const c of liveChildren) killTree(c);
  liveChildren.clear();
}

/**
 * Run one step. `timeoutMs` caps the whole step: when it runs out, every agent process still
 * running is stopped and the step fails. A step's own cleanup belongs in its `finally`.
 */
async function step(id, title, fn, { timeoutMs = STEP_TIMEOUT_MS } = {}) {
  const t0 = Date.now();
  console.log(`\n== ${id}: ${title}`);
  const rec = { id, title, status: "pass", detail: "", ms: 0 };
  steps.push(rec);
  let timer;
  try {
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => {
        stopLive();
        reject(new Error(`step timed out after ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
    });
    const work = Promise.resolve().then(fn);
    // If the limit wins, `work` may still reject later: that must not be an unhandled rejection.
    work.catch(() => undefined);
    const r = await Promise.race([work, limit]);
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
  } finally {
    clearTimeout(timer);
    // Nothing a step started may outlive it, whatever its result.
    stopLive();
  }
  rec.ms = Date.now() - t0;
  console.log(
    `   ${rec.status.toUpperCase()}${rec.detail ? `: ${rec.detail.split("\n")[0]}` : ""}`,
  );
  save();
  return rec;
}

function run(cmd, cmdArgs, o = {}) {
  const plan = planSpawn(cmd, cmdArgs);
  const r = spawnSync(plan.file, plan.args, {
    encoding: "utf8",
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
    timeout: o.timeout ?? 60_000,
    cwd: o.cwd,
    input: o.input,
    env: o.env ? { ...process.env, ...o.env } : undefined,
    windowsHide: true,
  });
  return {
    code: r.status ?? (r.error ? 127 : 1),
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim(),
    error: r.error?.message,
  };
}

/**
 * Run a long agent command without blocking the script. Resolves when it exits or times out.
 * `abortOn` is checked against the output as it arrives: a CLI that prints its sign-in prompt and
 * then waits for a browser is stopped at once instead of at the timeout.
 */
function runAsync(cmd, cmdArgs, o) {
  const plan = planSpawn(cmd, cmdArgs);
  const child = spawn(plan.file, plan.args, {
    cwd: o.cwd,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
    windowsHide: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  liveChildren.add(child);
  let out = "";
  let err = "";
  let aborted = false;
  let exited = false;
  const watch = () => {
    if (!aborted && o.abortOn && (o.abortOn.test(err) || o.abortOn.test(out))) {
      aborted = true;
      killTree(child);
    }
  };
  child.stdout.on("data", (d) => {
    out += d;
    watch();
  });
  child.stderr.on("data", (d) => {
    err += d;
    watch();
  });
  const done = new Promise((resolve) => {
    let finished = false;
    let grace;
    const finish = (r) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(grace);
      exited = true;
      liveChildren.delete(child);
      resolve({ out, err, aborted, ...r });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish({ code: null, timedOut: true });
    }, o.timeoutMs ?? TIMEOUT_MS);
    // "close" waits for the output pipes, and a server the CLI started (conveno mcp, a shell) can
    // keep them open after the CLI itself is gone. So the run ends shortly after "exit".
    child.on("exit", (code) => {
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ code, timedOut: false });
      }, 3000);
    });
    child.on("close", (code) => finish({ code, timedOut: false }));
    child.on("error", (e) => {
      err += e.message;
      finish({ code: 127, timedOut: false });
    });
  });
  return { child, done, exited: () => exited };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const conveno = (...a) => run(CONVENO_BIN, [...CONVENO_PREFIX, ...a]);

async function ask(question) {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return answer;
}

function makeRepo(label) {
  const base = mkdtempSync(join(tmpdir(), "cvn-real-"));
  tmpDirs.push(base);
  const dir = join(base, `conveno-real-${label}-${NONCE.slice(4)}`);
  mkdirSync(dir);
  const g = run("git", ["init", "-q", dir]);
  if (g.code !== 0) throw new Error(`git init failed: ${g.err || g.error}`);
  return dir;
}

const sessionName = (cli, repoDir) => {
  const base = repoDir.split(/[\\/]/).pop().toLowerCase();
  return `${cli}@${base}-1`;
};

async function waitForStatus(text, ms = 120_000, giveUp = () => false) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = conveno("status");
    if (r.out.includes(text)) return true;
    if (giveUp()) return false;
    await sleep(2000);
  }
  return false;
}

/** Read-only look at the daemon database for the nonce. Schema: messages(json), mailbox(state). */
function dbRows(needle) {
  const file = join(dataDir(), "conveno.db");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare(
        `SELECT m.id AS id, json_extract(m.json, '$.kind') AS kind, mb.session_id AS session_id, mb.state AS state
         FROM messages m LEFT JOIN mailbox mb ON mb.message_id = m.id
         WHERE m.json LIKE ?`,
      )
      .all(`%${needle}%`);
  } finally {
    db.close();
  }
}

/* ---------- per-CLI agent invocation ---------- */

const TOOL_NOTE = "Use the conveno MCP tools (whoami, list_sessions, send, inbox).";

/**
 * Why a CLI is left out of this run: not installed, not signed in, or not asked for. Filled by the
 * prereq step and, for the CLIs with no status command, by the first run that shows a sign-in error.
 */
const unavailable = new Map();
const markSignedOut = (cli, reason) =>
  unavailable.set(cli, `${LABEL[cli]} is not signed in (${reason})`);

/** A step that stops on purpose, with the reason. Thrown from helpers; `step` records a skip. */
class SkipStep extends Error {}

/**
 * Skip the step when a finished (or stopped) run shows the CLI cannot be tested here: it is not
 * signed in, or its organization blocks MCP servers. The CLI is left out of the later steps too.
 */
function skipIfUnusable(cli, res) {
  const blocked = blockedReason(cli, res);
  if (blocked) {
    const reason = `${LABEL[cli]} cannot use the Conveno MCP server here (${blocked})`;
    unavailable.set(cli, reason);
    throw new SkipStep(reason);
  }
  const why = signedOutReason(cli, res);
  if (why) {
    markSignedOut(cli, why);
    throw new SkipStep(unavailable.get(cli));
  }
}

/** The first line of some output, short enough for a report. */
const firstLine = (text) =>
  (
    String(text)
      .split(/\r?\n/)
      .find((l) => l.trim() !== "") ?? ""
  )
    .trim()
    .slice(0, 160);

/** The end of some output, for a failed step's data. */
const tail = (text, n = 1500) => String(text).trim().slice(-n);

/** Status line of one session in `conveno status`, or "". */
const statusLine = (name) =>
  conveno("status")
    .out.split("\n")
    .find((l) => l.includes(name)) ?? "";

/** Poll until `check` returns something truthy. Returns it, or null on timeout or when `giveUp()`. */
async function poll(check, ms, { every = 1000, giveUp = () => false } = {}) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    if (giveUp()) return null;
    await sleep(every);
  }
  return null;
}

/**
 * One scripted MCP session (`conveno mcp --cli cursor`, so it is never mistaken for a CLI under
 * test) that sends messages without a model call. Started on first use, closed before `liveness`.
 */
let probe;
async function getProbe() {
  if (probe) return probe;
  const repo = makeRepo("probe");
  const plan = planSpawn(CONVENO_BIN, [...CONVENO_PREFIX, "mcp", "--cli", "cursor"]);
  probe = await startProbe({
    file: plan.file,
    args: plan.args,
    cwd: repo,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  });
  const me = await probe.call("whoami");
  if (me.isError) throw new Error(`probe whoami failed: ${me.text.slice(0, 300)}`);
  return probe;
}

async function closeProbe() {
  const p = probe;
  probe = undefined;
  await p?.close().catch(() => undefined);
}

/** Send a message from the probe session. Returns the send tool's answer (it names the delivery tier). */
async function probeSend(to, text) {
  const r = await (await getProbe()).call("send", { to, text });
  if (r.isError) throw new Error(`probe send to ${to} failed: ${r.text.slice(0, 300)}`);
  return r.text;
}

/**
 * The receiver (always Claude Code here) polls its inbox until the sender's message arrives.
 * Then the sender runs whoami, list_sessions and send. Both are real CLI processes. A sender that
 * is not signed in turns the step into a skip, and the receiver is stopped at once.
 */
async function pair(senderCli, receiverCli, tag) {
  const rRepo = makeRepo(`${tag}r`);
  const sRepo = makeRepo(`${tag}s`);
  const rName = sessionName(receiverCli, rRepo);
  const sName = sessionName(senderCli, sRepo);
  const text = `${NONCE} ${tag} hello`;

  const recvPrompt =
    `${TOOL_NOTE} Call whoami. Then call inbox. If it returns no messages, run "sleep 5" in Bash and call inbox again, up to 40 times. ` +
    `When a message arrives, reply with exactly: GOT <the message text>. If none arrives, reply NONE.`;
  const [rBin, rArgs] = oneShot(receiverCli, recvPrompt, { canSleep: true, cwd: rRepo });
  const recv = runAsync(rBin, rArgs, { cwd: rRepo });

  const up = await waitForStatus(rName, 120_000, () => recv.exited());
  if (!up) {
    killTree(recv.child);
    const r = await recv.done;
    skipIfUnusable(receiverCli, r);
    throw new Error(
      `Receiver ${rName} never appeared in "conveno status". stderr: ${r.err.slice(0, 400)}`,
    );
  }

  const sendPrompt =
    `${TOOL_NOTE} Do these in order: 1) call whoami. 2) call list_sessions. ` +
    `3) call send with to="${rName}" and text="${text}". Then reply with the id the send tool returned.`;
  const [sBin, sArgs] = oneShot(senderCli, sendPrompt, { cwd: sRepo });
  const sender = await runAsync(sBin, sArgs, { cwd: sRepo, abortOn: ABORT_ON[senderCli] }).done;
  try {
    skipIfUnusable(senderCli, sender);
  } catch (e) {
    killTree(recv.child);
    await recv.done;
    throw e;
  }
  const receiver = await recv.done;

  const senderText = replyText(senderCli, sender);
  const receiverText = replyText(receiverCli, receiver);
  const rows = dbRows(text);
  const data = {
    senderSession: sName,
    receiverSession: rName,
    senderExit: sender.code,
    receiverExit: receiver.code,
    senderReply: senderText.slice(0, 300),
    receiverReply: receiverText.slice(0, 300),
    senderTimedOut: sender.timedOut === true,
    receiverTimedOut: receiver.timedOut === true,
    senderTrace: traceText(senderCli, sender),
    receiverTrace: traceText(receiverCli, receiver),
    dbRows: rows,
  };
  const problems = [];
  if (receiver.timedOut)
    problems.push(`receiver ${rName} timed out after ${Math.round(TIMEOUT_MS / 1000)} s`);
  if (sender.code !== 0)
    problems.push(
      `sender exited ${sender.code}${sender.timedOut ? " (timed out)" : ""}: ${sender.err.slice(0, 300)}`,
    );
  if (rows.length === 0) problems.push("message not found in the daemon database");
  else if (!rows.some((r) => r.state === "read" || r.state === "acked")) {
    problems.push(
      `message is in the database but state is ${rows.map((r) => r.state).join(",")}, not read`,
    );
  }
  if (!receiverText.includes(text))
    problems.push(
      `receiver reply does not contain the message text: ${receiverText.slice(0, 200)}`,
    );
  if (problems.length) throw Object.assign(new Error(problems.join("; ")), { data });
  return { detail: `${sName} -> ${rName}`, data };
}

/**
 * Auto delivery. The receiver is a one-shot run of `cli` that makes a series of tool calls, which
 * keeps its turn open for a while. With `conveno auto on` for it, a message sent while the turn is
 * open must reach it when the turn ends (the Stop hook continues it with the message), without it
 * calling `inbox`. The message comes from the probe session, so only the receiver costs quota.
 *
 * A one-shot mode that never runs Conveno's hooks is a skip, not a failure: the receiver's status
 * never changes to busy, because that change is made by a hook.
 */
const WAKE_CLIS = new Set(["claude", "opencode"]);

async function autoDelivery(cli, tag) {
  const repo = makeRepo(`${tag}r`);
  const name = sessionName(cli, repo);
  const text = `${NONCE} ${tag} auto`;
  const prompt =
    "Use the conveno MCP tool whoami. Call it 12 times, one call at a time, and wait for each result before the next call. Do not call any other tool and never call inbox. " +
    "Then reply with the single word DONE. If a message from another session shows up in the conversation while you work or afterwards, " +
    "reply with exactly: GOT <the message text> instead of DONE.";
  const [bin, args] = oneShot(cli, prompt, { cwd: repo });
  // The probe session takes a few seconds to start on a slow machine. Start it now, so the message
  // is not sent after the receiver's short turn has already ended.
  await getProbe();
  const t0 = Date.now();
  const recv = runAsync(bin, args, { cwd: repo, abortOn: ABORT_ON[cli] });
  try {
    const up = await waitForStatus(name, 120_000, () => recv.exited());
    if (!up) {
      killTree(recv.child);
      const r = await recv.done;
      skipIfUnusable(cli, r);
      throw new Error(`${name} never appeared in "conveno status". stderr: ${r.err.slice(0, 400)}`);
    }
    const on = conveno("auto", "on", name);
    if (on.code !== 0)
      throw new Error(
        `conveno auto on ${name} failed (${on.code}): ${(on.err || on.out).slice(0, 300)}`,
      );

    // The status line of the receiver each time it changes, with the time since it started.
    const timeline = [];
    const busy = await poll(
      () => {
        const line = statusLine(name).replace(/\s+/g, " ").trim();
        if (timeline.at(-1)?.[1] !== line) timeline.push([Date.now() - t0, line]);
        return /\bbusy\b/.test(line);
      },
      120_000,
      { every: 500, giveUp: () => recv.exited() },
    );
    if (!busy) {
      killTree(recv.child);
      const r = await recv.done;
      skipIfUnusable(cli, r);
      if (cli !== "claude") {
        throw new SkipStep(
          `${LABEL[cli]}'s one-shot mode does not run Conveno's hooks (the session never showed busy), so there is no end-of-turn delivery to check`,
        );
      }
      throw Object.assign(
        new Error(
          `${name} never showed busy, so its hooks did not run: ${tail(r.err, 300)}${r.timedOut ? " (timed out)" : ""}`,
        ),
        {
          data: {
            receiverTrace: traceText(cli, r),
            statusTimeline: timeline,
            exitedAtMs: Date.now() - t0,
          },
        },
      );
    }

    const busyAt = Date.now() - t0;
    const sent = await probeSend(name, text);
    const sentAt = Date.now() - t0;
    const receiver = await recv.done;
    const endedAt = Date.now() - t0;
    const reply = replyText(cli, receiver);
    const rows = dbRows(text);
    const data = {
      receiverSession: name,
      sendAnswer: sent.slice(0, 300),
      receiverExit: receiver.code,
      receiverReply: reply.slice(0, 300),
      receiverTrace: traceText(cli, receiver),
      // Milliseconds since the receiver started: when it showed busy, when the message was sent,
      // when the receiver exited. A message sent after the end cannot be delivered at the end.
      timingMs: { busyAt, sentAt, endedAt },
      dbRows: rows,
    };
    const problems = [];
    if (sentAt >= endedAt)
      problems.push("the message was sent after the receiver's turn had already ended");
    // Only Claude Code and OpenCode can be woken when idle, and only their send answer says "auto
    // mode is on" (the daemon's `live` tier). The others get the message at the end of the turn,
    // and their answer names their usual tier.
    if (WAKE_CLIS.has(cli) && !/auto mode is on/i.test(sent))
      problems.push(
        `the send answer does not say auto mode is on for the receiver: ${sent.slice(0, 200)}`,
      );
    if (receiver.code !== 0)
      problems.push(
        `receiver exited ${receiver.code}${receiver.timedOut ? " (timed out)" : ""}: ${receiver.err.slice(0, 300)}`,
      );
    if (rows.length === 0) problems.push("message not found in the daemon database");
    else if (rows.every((r) => r.state === "queued"))
      problems.push(
        "message is still queued: the turn ended without Conveno's Stop hook continuing it with the message",
      );
    if (!reply.includes(text))
      problems.push(`receiver reply does not contain the message text: ${reply.slice(0, 200)}`);
    if (problems.length) throw Object.assign(new Error(problems.join("; ")), { data });
    return { detail: `${name}: ${rows.map((r) => r.state).join(",")} at end of turn`, data };
  } finally {
    killTree(recv.child);
  }
}

/**
 * An ACP worker. `conveno spawn <cli> --acp` starts it with a tiny task; when its first turn is
 * done and it is idle, the probe session sends it a message, which must wake it (idle wake), and
 * its answer must show up in `conveno attach`. The replies are sums, so the expected text is not in
 * the prompts and cannot be matched against them. The first start can fetch the adapter with npx.
 */
async function acpWorker(cli, tag, [a1, b1, a2, b2]) {
  const repo = makeRepo(`${tag}w`);
  const name = sessionName(cli, repo);
  const ready = `READY ${a1 + b1}`;
  const pong = `PONG ${a2 + b2}`;
  const task = `Reply with the word READY and then the sum of ${a1} and ${b1}. Nothing else.`;
  const wake = `${NONCE} ${tag} wake: reply with the word PONG and then the sum of ${a2} and ${b2}. Nothing else.`;
  const authText =
    /authentication required|sign in first|not logged in|please run \/login|not signed in/i;
  let started = false;
  try {
    const sp = await runAsync(
      CONVENO_BIN,
      [
        ...CONVENO_PREFIX,
        "spawn",
        cli,
        "--acp",
        "--cwd",
        repo,
        "--name",
        name,
        "--task",
        task,
        "--yes",
      ],
      { cwd: repo, timeoutMs: ACP_SPAWN_TIMEOUT_MS },
    ).done;
    const spOut = `${sp.out}\n${sp.err}`;
    started = sp.code === 0;
    if (sp.code !== 0) {
      if (authText.test(spOut)) {
        markSignedOut(cli, firstLine(spOut.split("\n").find((l) => authText.test(l)) ?? spOut));
        throw new SkipStep(unavailable.get(cli));
      }
      if (/adapter/i.test(spOut) && /conveno init/i.test(spOut))
        throw new SkipStep(`no ACP adapter for ${LABEL[cli]}: ${firstLine(spOut)}`);
      throw Object.assign(
        new Error(
          `conveno spawn ${cli} --acp exited ${sp.code}${sp.timedOut ? " (timed out)" : ""}: ${firstLine(sp.err || sp.out)}`,
        ),
        { data: { out: sp.out.slice(0, 1500), err: sp.err.slice(0, 1500) } },
      );
    }
    const turns = () => conveno("attach", name, "--no-follow", "--lines", "50").out;
    const failedAuth = () => {
      const t = `${statusLine(name)}\n${turns()}`;
      return authText.test(t) ? firstLine(t.split("\n").find((l) => authText.test(l)) ?? t) : null;
    };

    const first = await poll(() => turns().includes(ready), 240_000, {
      every: 2000,
      giveUp: () => failedAuth() !== null,
    });
    if (!first) {
      const why = failedAuth();
      if (why) {
        markSignedOut(cli, why);
        throw new SkipStep(unavailable.get(cli));
      }
      throw Object.assign(new Error(`the first task's answer "${ready}" never showed in attach`), {
        data: { attach: turns().slice(-1500), status: statusLine(name) },
      });
    }
    const idle = await poll(() => /\bidle\b/.test(statusLine(name)), 60_000);
    if (!idle) throw new Error(`${name} did not become idle after its first task`);

    const sent = await probeSend(name, wake);
    // Waking is Conveno's part: the wake prompt must reach the worker and start a turn. Following
    // it is the model's part: a weak model may answer its first task again instead of the sum.
    // So a turn after the wake prompt is the pass, and the exact answer is reported next to it.
    const replied = () => {
      const t = turns();
      const at = t.indexOf(`${NONCE} ${tag} wake`);
      return at >= 0 && /\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d agent\n/.test(t.slice(at));
    };
    const woke = await poll(replied, 240_000, { every: 2000 });
    const answered = woke
      ? await poll(() => turns().includes(pong), 45_000, { every: 2000 })
      : null;
    const rows = dbRows(`${NONCE} ${tag} wake`);
    const data = {
      worker: name,
      sendAnswer: sent.slice(0, 300),
      dbRows: rows,
      attach: turns().slice(-1500),
      answeredAsked: answered !== null,
    };
    const problems = [];
    if (!woke) problems.push("the idle worker never started a turn for the message");
    if (rows.length === 0) problems.push("message not found in the daemon database");
    else if (rows.every((r) => r.state === "queued"))
      problems.push("message is still queued: the worker was not woken");
    if (problems.length) throw Object.assign(new Error(problems.join("; ")), { data });
    return {
      detail: answered
        ? `${name} woke from idle and answered`
        : `${name} woke from idle and replied, but not with "${pong}" (the model did not follow the message)`,
      data,
    };
  } finally {
    if (started) conveno("stop", name);
  }
}

/* ---------- the run ---------- */

console.log(`Conveno real-CLI check. Nonce ${NONCE}. Report: ${REPORT}`);
console.log("This runs on your real home directory and real CLI logins.");

/** Every step the run can have, so a run that cannot start still reports each one as skipped. */
const PAIR_SENDERS = [
  ["claude", "cc", "Claude Code sends to Claude Code (non-interactive, claude -p)"],
  ["opencode", "oc", "OpenCode sends to Claude Code (opencode run)"],
  ["codex", "cx", "Codex sends to Claude Code (codex exec, best effort)"],
  ["copilot", "cp", "GitHub Copilot CLI sends to Claude Code (copilot -p)"],
  ["antigravity", "ag", "Antigravity sends to Claude Code (agy -p)"],
  ["grok", "gk", "Grok Build sends to Claude Code (grok -p)"],
];
const AUTO_RECEIVERS = [
  ["claude", "acl"],
  ["opencode", "aoc"],
  ["codex", "acx"],
  ["copilot", "acp"],
  ["antigravity", "aag"],
  ["grok", "agk"],
];
const ACP_WORKERS = [
  ["codex", "xcx", [17, 25, 30, 31]],
  ["claude", "xcc", [12, 19, 23, 29]],
];
const allStepIds = () => [
  ...PAIR_SENDERS.map(([cli, , title]) => [`pair-${cli}-claude`, title]),
  ...AUTO_RECEIVERS.map(([cli]) => [
    `auto-${cli}`,
    `${LABEL[cli]} receives a message mid-turn and gets it at the end of the turn (auto on)`,
  ]),
  ...ACP_WORKERS.map(([cli]) => [
    `acp-${cli}`,
    `conveno spawn ${cli} --acp: tiny task, idle wake by a message, answer arrives`,
  ]),
];

{
  const unknown = unknownStepEntries(
    [...STEPS_ONLY, ...STEPS_SKIP],
    allStepIds().map(([id]) => id),
  );
  if (unknown.length) {
    console.error(
      `Unknown entry in --steps/--skip: ${unknown.join(", ")}. Steps: ${allStepIds()
        .map(([id]) => id)
        .join(", ")}. Groups: pair, auto, acp. A CLI name picks its pair and auto steps.`,
    );
    process.exit(1);
  }
}

let targets = [];
let features = { acpAdapters: false, spawnAcp: false, auto: false, doctorCli: false };

/** `claude auth status` says whether it is signed in, with no model call. */
function signInPreflight(cli) {
  if (cli === "claude") {
    const r = run("claude", ["auth", "status"]);
    try {
      const v = JSON.parse(r.out);
      if (v && v.loggedIn === false) return "claude auth status: not logged in";
    } catch {
      // Not JSON: fall through to the text check.
    }
    return /not logged in/i.test(`${r.out}\n${r.err}`) ? firstLine(r.out || r.err) : null;
  }
  // Not Codex: with a custom `model_provider` and an `env_key` (a gateway), `codex login status`
  // says "Not logged in" although `codex exec` works. The first run decides, like for the CLIs with
  // no status command (a real 401 stops the run at once and becomes a skip).
  return null;
}

const pre = await step("prereq", "Check Node, conveno and the installed CLIs", () => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24) throw new Error(`Node ${process.version} is too old. Install Node 24 or newer.`);
  const v = conveno("--version");
  if (v.code !== 0) {
    throw new Error(
      `"${CONVENO} --version" failed (${v.error ?? v.err}). Install conveno or pass --conveno <path>.`,
    );
  }
  const found = {};
  for (const c of CLI_IDS) {
    const r = run(BIN[c], ["--version"]);
    found[c] = r.code === 0 ? r.out.split("\n")[0] : null;
  }
  const git = run("git", ["--version"]);
  if (git.code !== 0) throw new Error("git is required for the temporary test repos.");
  const listed = opt("--clis");
  const wanted = listed ? parseCliList(listed) : undefined;
  if (wanted?.unknown.length)
    throw new Error(
      `Unknown CLI in --clis: ${wanted.unknown.join(", ")}. Known: ${CLI_IDS.join(", ")}.`,
    );
  const signedOut = {};
  for (const c of CLI_IDS) {
    if (!found[c]) unavailable.set(c, `${LABEL[c]} is not installed (${BIN[c]} --version failed)`);
    else if (wanted && !wanted.ids.includes(c)) unavailable.set(c, `${LABEL[c]} is not in --clis`);
    else {
      const why = signInPreflight(c);
      if (why) {
        signedOut[c] = why;
        markSignedOut(c, why);
      }
    }
  }
  targets = CLI_IDS.filter((c) => !unavailable.has(c));
  const helpOf = (...a) => conveno(...a, "--help");
  features = {
    acpAdapters: helpOf("init").out.includes("--acp-adapters"),
    spawnAcp: helpOf("spawn").out.includes("--acp"),
    auto: helpOf("auto").code === 0,
    doctorCli: helpOf("doctor").out.includes("--cli"),
  };
  const left = CLI_IDS.filter((c) => unavailable.has(c)).map((c) => `${c}: ${unavailable.get(c)}`);
  return {
    detail: `conveno ${v.out}; using ${targets.join(", ") || "none"}${left.length ? `; left out: ${left.join("; ")}` : ""}`,
    data: {
      conveno: v.out,
      found,
      targets,
      signedOut,
      leftOut: Object.fromEntries(unavailable),
      features,
    },
  };
});

if (pre.status === "fail") {
  save();
  console.error(`\nStopping: ${pre.detail}`);
  process.exit(1);
}

// Claude Code receives in every pair. Without it nothing can be tested, and nothing is changed.
if (!targets.includes("claude")) {
  const why = `Claude Code is the receiver in every check, and it is not usable: ${unavailable.get("claude")}`;
  for (const [id, title] of allStepIds()) {
    if (selected(id)) await step(id, title, () => ({ skip: why }));
  }
  save();
  console.log(`\nNothing was tested and nothing was changed. ${why}`);
  console.log(
    `Done: ${report.summary.pass} passed, ${report.summary.fail} failed, ${report.summary.skip} skipped. Report: ${REPORT}`,
  );
  process.exit(0);
}

// A run killed with SIGKILL skips its uninstall. Its marker is still here: show it and clean up
// first, under the same approval rules as init. Nothing is changed without approval.
const MARKER = markerPath(dataDir());
const SETTINGS_FILE = join(dataDir(), "settings.json");
if (readMarker(MARKER).kind !== "none") {
  let outcome = "none";
  await step("stale-cleanup", "Clean up after an earlier interrupted run", async () => {
    outcome = await cleanupStale({
      markerFile: MARKER,
      settingsFile: SETTINGS_FILE,
      conveno: (...a) => conveno(...a),
      approved: flag("--approve-init"),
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

// Which optional parts run. The ACP steps need the adapters flag on init and npx for the adapters.
const runAuto = !flag("--no-auto") && features.auto;
const npx = run("npx", ["--version"]);
const acpSkip = flag("--no-acp")
  ? "skipped with --no-acp"
  : !features.spawnAcp || !features.acpAdapters
    ? "this conveno build has no `spawn --acp` or `init --acp-adapters`"
    : npx.code !== 0
      ? "npx is not on PATH, and the ACP adapters are fetched with it"
      : null;
const autoSkip = flag("--no-auto")
  ? "skipped with --no-auto"
  : features.auto
    ? null
    : "this conveno build has no `conveno auto`";

// Show the plan, then ask. Nothing is changed before this point.
console.log("\n--- PLAN (nothing has been changed yet) ---");
console.log(
  `1. conveno init --yes --cli ${targets.join(",")}${acpSkip ? "" : " --acp-adapters"}   (edits the CLIs' config; conveno backs up each file first)`,
);
if (!acpSkip) {
  console.log(
    `   --acp-adapters lets "conveno spawn --acp" fetch the pinned Codex and Claude adapters with npx (third-party npm packages).`,
  );
  console.log(
    `   It is saved in ${SETTINGS_FILE}, which this run puts back the way it was at the end.`,
  );
}
console.log(
  "2. Start two real sessions per pair in temporary git repos, send a message, check the daemon database.",
);
console.log(
  `3. ${runAuto ? "Auto delivery: a message sent mid-turn must arrive at the end of the turn." : "(auto-delivery steps skipped)"}`,
);
console.log(
  `4. ${acpSkip ? `(ACP worker steps skipped: ${acpSkip})` : "ACP workers for Codex and Claude: a tiny task, a wake-up message, the answer."}`,
);
console.log(
  `5. ${flag("--keep-installed") ? "Leave Conveno installed." : "conveno uninstall --yes   (restores the config files)"}`,
);
console.log(
  "Every agent run uses a one-line prompt in a temporary folder. The sign-in state of each CLI is read from its own output, never from its files.",
);
console.log("Preview of the exact config changes:");
const preview = conveno("init", "--dry-run", "--cli", targets.join(","));
if (preview.code === 0) console.log(preview.out);
else
  console.log(
    '   (no --dry-run in this conveno build. "conveno init" without --yes prints the exact diff and asks.)',
  );
report.plan = { targets, dryRun: preview.code === 0 ? preview.out : null, acpSkip, autoSkip };

let approved = flag("--approve-init");
if (!approved) {
  const a = await ask("Apply these changes to your real configuration? [y/N] ");
  if (a === null) {
    save();
    console.error(
      "\nNo terminal and no --approve-init. Review the plan above, then re-run with --approve-init.",
    );
    process.exit(2);
  }
  approved = a === "y" || a === "yes";
}
if (!approved) {
  await step("init", "conveno init", () => ({ skip: "not approved" }));
  save();
  console.log("Not approved. Nothing was changed.");
  process.exit(2);
}

let initAttempted = false;
// Conveno's own settings.json, as it was before init recorded the npx consent in it.
const settingsBefore = acpSkip
  ? undefined
  : existsSync(SETTINGS_FILE)
    ? readFileSync(SETTINGS_FILE, "utf8")
    : null;
try {
  initAttempted = true;
  // Written before init and removed after a successful uninstall, so a killed run leaves a trace.
  if (!flag("--keep-installed")) {
    writeMarker(MARKER, {
      nonce: NONCE,
      pid: process.pid,
      startedAt: report.startedAt,
      platform: report.platform,
      targets,
      conveno: CONVENO,
      ...(settingsBefore !== undefined ? { settingsBefore } : {}),
    });
  }
  await step("init", "conveno init --yes", () => {
    const r = conveno(
      "init",
      "--yes",
      "--cli",
      targets.join(","),
      ...(acpSkip ? [] : ["--acp-adapters"]),
    );
    if (r.code !== 0) throw new Error(`init failed (${r.code}): ${r.err || r.out}`.slice(0, 600));
    return { detail: "applied", data: { output: r.out.slice(0, 2000) } };
  });

  await step("doctor", "conveno doctor reports each CLI as configured", () => {
    // Only the CLIs under test count: another CLI on the machine may be outdated or broken, and
    // that is not what this run checks. Newer builds scope the check themselves with --cli.
    const r = conveno("doctor", ...(features.doctorCli ? ["--cli", targets.join(",")] : []));
    const rows = new Map();
    for (const line of r.out.split("\n")) {
      const m = /^\s+\S+\s+(\S+)\s{2,}\S/.exec(line);
      if (m && CLI_IDS.includes(m[1])) rows.set(m[1], line);
    }
    const missing = targets.filter((c) => !rows.has(c));
    if (missing.length) throw new Error(`doctor output has no row for ${missing.join(", ")}`);
    if (r.code !== 0) {
      // An older build cannot scope the check: judge the rows of the CLIs under test only.
      const bad = targets.filter((c) =>
        /older than the minimum|config could not be read/i.test(rows.get(c)),
      );
      if (features.doctorCli || bad.length)
        throw new Error(
          `doctor exited ${r.code}${bad.length ? ` (${bad.join(", ")})` : ""}: ${(r.err || r.out).slice(0, 400)}`,
        );
      return {
        detail: `exit ${r.code} comes from CLIs outside --clis; the rows of ${targets.join(", ")} are fine`,
        data: { output: r.out.slice(0, 3000) },
      };
    }
    return { data: { output: r.out.slice(0, 3000) } };
  });

  await step("daemon", "daemon starts", () => {
    const r = conveno("daemon", "start");
    const s = conveno("daemon", "status");
    if (s.code !== 0)
      throw new Error(`daemon status exited ${s.code}: ${(s.err || s.out).slice(0, 300)}`);
    return { detail: s.out.split("\n")[0], data: { start: r.out, status: s.out } };
  });

  await step(
    "hook-smoke",
    "conveno hook claude UserPromptSubmit prints nothing outside a session",
    () => {
      const r = run(CONVENO_BIN, [...CONVENO_PREFIX, "hook", "claude", "UserPromptSubmit"], {
        input: "{}",
        timeout: 10_000,
      });
      if (r.code !== 0) throw new Error(`hook exited ${r.code}, a hook must always exit 0`);
      if (r.out !== "")
        throw new Error(`hook printed text for a pid with no session: ${r.out.slice(0, 200)}`);
    },
  );

  for (const [cli, tag, title] of PAIR_SENDERS) {
    if (!selected(`pair-${cli}-claude`)) continue;
    await step(`pair-${cli}-claude`, title, () =>
      unavailable.has(cli) ? { skip: unavailable.get(cli) } : pair(cli, "claude", tag),
    );
  }

  for (const [cli, tag] of AUTO_RECEIVERS) {
    if (!selected(`auto-${cli}`)) continue;
    await step(
      `auto-${cli}`,
      `${LABEL[cli]} receives a message mid-turn and gets it at the end of the turn (auto on)`,
      () =>
        autoSkip
          ? { skip: autoSkip }
          : unavailable.has(cli)
            ? { skip: unavailable.get(cli) }
            : autoDelivery(cli, tag),
    );
  }

  for (const [cli, tag, sums] of ACP_WORKERS) {
    if (!selected(`acp-${cli}`)) continue;
    await step(
      `acp-${cli}`,
      `conveno spawn ${cli} --acp: tiny task, idle wake by a message, answer arrives`,
      () =>
        acpSkip
          ? { skip: acpSkip }
          : unavailable.has(cli)
            ? { skip: unavailable.get(cli) }
            : acpWorker(cli, tag, sums),
      { timeoutMs: ACP_STEP_TIMEOUT_MS },
    );
  }

  // The probe session is a test session too: it must be gone before the liveness check.
  await closeProbe();

  await step("liveness", "finished sessions are not listed as online", async () => {
    const stale = () =>
      conveno("status")
        .out.split("\n")
        .filter((l) => l.includes("conveno-real-") && /idle|busy|waiting/i.test(l));
    // The daemon checks liveness on a timer, so a session whose CLI exited a moment ago can still
    // show for a short while. It must be gone within the window.
    const gone = await poll(() => stale().length === 0, 90_000, { every: 3000 });
    if (!gone)
      throw new Error(
        `sessions still shown online 90 s after their CLI exited:\n${stale().join("\n")}`,
      );
  });

  if (flag("--manual")) {
    await step("manual", "Interactive two-terminal check", async () => {
      const a = makeRepo("m1");
      const b = makeRepo("m2");
      const p = manualPrompts(sessionName("claude", a), sessionName("claude", b));
      console.log("\nOpen two terminals.");
      console.log(`Terminal 1:  cd "${a}" && claude`);
      console.log(`Terminal 2:  cd "${b}" && claude`);
      console.log("\nPaste in terminal 1, one at a time:");
      for (const t of p.terminal1) console.log(`  > ${t}`);
      console.log("\nThen in terminal 2:");
      for (const t of p.terminal2) console.log(`  > ${t}`);
      console.log("\nExpected:");
      for (const t of p.expect) console.log(`  - ${t}`);
      const ans = await ask("\nPress Enter when done (or type skip): ");
      if (ans === null) return { skip: "no terminal to wait on; prompts printed above" };
      if (ans === "skip") return { skip: "skipped by user" };
      const rows = dbRows(NONCE);
      const manualRows = rows.filter((r) => r.kind === "text");
      if (manualRows.length === 0) throw new Error("no message with the nonce reached the daemon");
      const states = manualRows.map((r) => r.state);
      const hookDelivered = states.some((s) => s === "delivered" || s === "read" || s === "acked");
      return { detail: `states: ${states.join(", ")}`, data: { rows: manualRows, hookDelivered } };
    });
  }
} finally {
  await closeProbe();
  stopLive();
  // Always undo what init did, also when init or a pair failed: a failed init may have left
  // files changed. Its own step, so the report shows whether the cleanup worked.
  if (initAttempted) {
    // First, while the daemon still runs: forget this run's own test sessions. Only the daemon
    // can remove them, so this comes before the uninstall step stops it. A session whose CLI is
    // still running is skipped, never removed. It runs with --keep-installed too: the sessions
    // are test leftovers whether or not Conveno stays installed.
    await step("forget", "conveno forget removes this run's test sessions", () => {
      const r = conveno(...forgetArgs(NONCE));
      if (r.code === 1 && /not running/i.test(r.err))
        return { skip: "the daemon is not running, so it holds no sessions" };
      if (r.code !== 0)
        throw new Error(`forget failed (${r.code}): ${(r.err || r.out).slice(0, 400)}`);
      return {
        detail: r.out.split("\n").filter(Boolean).pop() ?? "",
        data: { output: r.out.slice(0, 2000) },
      };
    });
  }
  if (initAttempted && !flag("--keep-installed")) {
    await step(
      "uninstall",
      "daemon stop, conveno uninstall --yes, then doctor shows CLIs not configured",
      () => {
        const stop = conveno("daemon", "stop");
        const r = conveno("uninstall", "--yes");
        if (r.code !== 0)
          throw new Error(`uninstall failed (${r.code}): ${(r.err || r.out).slice(0, 500)}`);
        if (settingsBefore !== undefined) restoreSettings(SETTINGS_FILE, settingsBefore);
        removeMarker(MARKER);
        const d = conveno("doctor");
        return {
          detail: "uninstalled",
          data: {
            daemonStop: stop.out.slice(0, 500),
            uninstall: r.out.slice(0, 2000),
            doctor: d.out.slice(0, 2000),
          },
        };
      },
    );
  }
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
  save();
}
const bad = steps.filter((s) => s.status === "fail");
console.log(
  `\nDone: ${report.summary.pass} passed, ${report.summary.fail} failed, ${report.summary.skip} skipped. Report: ${REPORT}`,
);
for (const s of steps.filter((x) => x.status === "skip"))
  console.log(`  skip ${s.id}: ${s.detail.split("\n")[0]}`);
for (const s of bad) console.log(`  FAIL ${s.id}: ${s.detail.split("\n")[0]}`);
process.exit(bad.length ? 1 : 0);
