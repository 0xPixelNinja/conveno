#!/usr/bin/env node
// Real-CLI check of ACP worker permissions (`conveno spawn <cli> --access read|edit|full`). Plain
// Node (>= 24), no dependencies. This script plays the LEAD: it registers a fake lead session with
// the daemon over its IPC, runs `conveno spawn` as its own child (so the spawner is found from the
// process ancestry), answers the workers' permission asks and reads their replies. See README.md.
//
// Runs on the REAL home directory, because the real CLIs need your logins. It changes CLI config
// through `conveno setup`, undone with `conveno uninstall` at the end unless --keep-installed.

import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { planSpawn } from "../../core/src/win-spawn.ts";
import { BIN, CLI_IDS, LABEL, parseCliList } from "./clis.ts";
import {
  cleanupStale,
  markerPath,
  readMarker,
  removeMarker,
  restoreSettings,
  writeMarker,
} from "./marker.ts";
import { grepLog, judge, parseAsk, SCENARIOS, summaryTable, taskText, trim } from "./perm.ts";

const USAGE = `Usage: node perm.mjs [options]

  --conveno <cmd>       How to run conveno (default: conveno). A .js path runs through this Node.
  --clis <list>         Comma list from claude,codex,opencode,grok,antigravity (or agy)
                        (default: claude,codex,opencode,grok,antigravity; installed ones only)
  --scenarios <list>    Comma list from read-list,read-deny,edit-allow,full (default: all four)
  --approve-setup       Approve "conveno setup --yes". Without a terminal the script prints the
                        plan and stops (exit code 2) unless this is set.
  --keep-installed      Do not run "conveno uninstall" at the end
  --data-dir <dir>      Conveno data dir (default: the platform default)
  --work-dir <dir>      Where the test folders go (default: a temp dir)
  --report <file>       JSON report path (default: ./perm-report.json)
  --timeout <s>         Per scenario, spawn until the reply (default: 360)
  --grace <s>           After the first reply, keep listening this long for more asks (default: 8)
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
const REPORT = resolve(opt("--report", join(process.cwd(), "perm-report.json")));
const SCENARIO_MS = Number(opt("--timeout", "360")) * 1000;
const GRACE_MS = Number(opt("--grace", "8")) * 1000;
const NONCE = `pm${randomBytes(3).toString("hex")}`;
const CONVENO_IS_SCRIPT = /\.(c|m)?js$/i.test(CONVENO);
const CONVENO_BIN = CONVENO_IS_SCRIPT ? process.execPath : CONVENO;
const CONVENO_PREFIX = CONVENO_IS_SCRIPT ? [resolve(CONVENO)] : [];
const WORK = resolve(opt("--work-dir", mkdtempSync(join(tmpdir(), "cvn-perm-"))));
mkdirSync(WORK, { recursive: true });
const LEAD_NAME = `permlead-${NONCE}`;
const DEFAULT_CLIS = "claude,codex,opencode,grok,antigravity";

function dataDir() {
  const given = opt("--data-dir");
  if (given) return given;
  const home = homedir();
  if (IS_WIN) return join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "conveno");
  if (process.platform === "darwin") return join(home, "Library", "Application Support", "conveno");
  const xdg = process.env.XDG_DATA_HOME;
  return join(xdg?.startsWith("/") ? xdg : join(home, ".local", "share"), "conveno");
}

/** The daemon endpoint, as packages/protocol/src/paths.ts defaultSocketPath. */
function socketPath() {
  if (IS_WIN) {
    const user = (process.env.USERNAME ?? process.env.USER ?? "user").replace(
      /[^A-Za-z0-9._-]/g,
      "_",
    );
    return `\\\\.\\pipe\\convenod-${user || "user"}`;
  }
  const xdg = process.env.XDG_RUNTIME_DIR;
  if (xdg?.startsWith("/")) return `${xdg.replace(/\/+$/, "")}/conveno/convenod.sock`;
  const home = process.env.HOME || homedir();
  return `${home.replace(/\/+$/, "")}/.conveno/run/convenod.sock`;
}

/* ---------- report and steps ---------- */

const steps = [];
const results = [];
const report = {
  nonce: NONCE,
  startedAt: new Date().toISOString(),
  platform: `${process.platform} ${process.arch}`,
  node: process.version,
  conveno: CONVENO,
  workDir: WORK,
  lead: LEAD_NAME,
  steps,
  results,
  summary: {},
};

function save() {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    pass: results.filter((r) => r.verdict === "pass").length,
    fail: results.filter((r) => r.verdict === "fail").length,
    unknown: results.filter((r) => r.verdict === "unknown").length,
    skip: results.filter((r) => r.verdict === "skip").length,
    stepFailures: steps.filter((s) => s.status === "fail").length,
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

/** Like `run`, but the event loop keeps going (the fake lead's heartbeat and inbox). */
function runAsync(cmd, cmdArgs, o = {}) {
  return new Promise((done) => {
    const plan = planSpawn(cmd, cmdArgs);
    const child = spawn(plan.file, plan.args, {
      cwd: o.cwd,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += String(d);
    });
    child.stderr.on("data", (d) => {
      err += String(d);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), o.timeout ?? 180_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: 127, out, err: err + e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, out: out.trim(), err: err.trim() });
    });
  });
}
const convenoAsync = (a, o) => runAsync(CONVENO_BIN, [...CONVENO_PREFIX, ...a], o);

async function ask(question) {
  if (!process.stdin.isTTY) return null;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return answer;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape character is the point
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const tailLines = (text, n) => text.split(/\r?\n/).slice(-n).join("\n");

/* ---------- daemon IPC (newline-delimited JSON-RPC, see packages/protocol) ---------- */

const PROTOCOL_VERSION = "conveno/1";
const hmac = (token, text) => createHmac("sha256", token).update(text).digest("hex");

class Ipc {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = "";
    this.closed = false;
    socket.on("data", (d) => {
      this.buf += String(d);
      for (;;) {
        const nl = this.buf.indexOf("\n");
        if (nl < 0) break;
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const p = typeof msg.id === "number" ? this.pending.get(msg.id) : undefined;
        if (!p) continue;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${msg.error.message ?? "IPC error"} (${p.method})`));
        else p.resolve(msg.result);
      }
    });
    const failAll = (why) => {
      this.closed = true;
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error(`${why} (${p.method})`));
      }
    };
    socket.on("error", (e) => failAll(`IPC socket error: ${e.message}`));
    socket.on("close", () => failAll("IPC socket closed"));
  }

  call(method, params = {}, timeoutMs = 10_000) {
    if (this.closed) return Promise.reject(new Error(`IPC is closed (${method})`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  close() {
    this.socket.destroy();
  }
}

/** Connect and run the mutual handshake: hello (the daemon proves the token), then auth. */
async function connectIpc() {
  const token = readFileSync(join(dataDir(), "daemon.token"), "utf8").trim();
  if (!token) throw new Error("the daemon token file is empty");
  const socket = await new Promise((resolve, reject) => {
    const s = createConnection(socketPath());
    s.once("error", reject);
    s.once("connect", () => {
      s.off("error", reject);
      resolve(s);
    });
  });
  const ipc = new Ipc(socket);
  try {
    const nonce = randomBytes(32).toString("hex");
    const hello = await ipc.call("hello", {
      protocolVersion: PROTOCOL_VERSION,
      client: "mcp",
      nonce,
    });
    const want = Buffer.from(hmac(token, `${PROTOCOL_VERSION} daemon ${nonce}`));
    const got = Buffer.from(String(hello.proof));
    if (want.length !== got.length || !timingSafeEqual(want, got))
      throw new Error(`the process on ${socketPath()} is not the Conveno daemon`);
    await ipc.call("auth", { proof: hmac(token, `${PROTOCOL_VERSION} client ${hello.challenge}`) });
    ipc.daemonVersion = hello.daemonVersion;
    return ipc;
  } catch (e) {
    ipc.close();
    throw e;
  }
}

/* ---------- the fake lead ---------- */

class Lead {
  constructor(ipc, cwd) {
    this.ipc = ipc;
    this.cwd = cwd;
    this.seen = new Set();
    this.id = undefined;
    this.beat = undefined;
  }

  async register() {
    const r = await this.ipc.call("session.register", {
      name: LEAD_NAME,
      cli: "claude",
      cwd: this.cwd,
      pid: process.pid,
      hostPid: process.pid,
    });
    this.id = r.session.id;
    this.beat = setInterval(() => {
      this.ipc.call("session.heartbeat", { sessionId: this.id, pid: process.pid }).catch(() => {});
    }, 10_000);
    return r.session;
  }

  /** New messages for the lead, acked. */
  async inbox() {
    const r = await this.ipc.call("message.inbox", {
      sessionId: this.id,
      unreadOnly: true,
      limit: 50,
    });
    const fresh = r.messages.filter((m) => !this.seen.has(m.id));
    for (const m of fresh) this.seen.add(m.id);
    if (r.messages.length > 0) {
      await this.ipc
        .call("message.ack", { sessionId: this.id, ids: r.messages.map((m) => m.id).slice(0, 100) })
        .catch(() => {});
    }
    return fresh;
  }

  answer(requestId, answer) {
    return this.ipc.call("permission.answer", { sessionId: this.id, requestId, answer });
  }

  async unregister() {
    clearInterval(this.beat);
    if (this.id) await this.ipc.call("session.unregister", { sessionId: this.id }).catch(() => {});
    this.ipc.close();
  }
}

/* ---------- one scenario ---------- */

function spawnLogFor(name) {
  const file = join(dataDir(), "logs", "spawn", `${name}.log`);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

async function runScenario(lead, cli, sc) {
  const folder = join(WORK, `${cli}-${sc.id}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const f of sc.seed) writeFileSync(join(folder, f), `${f}\n`);
  const tag = `${NONCE}-${cli.slice(0, 3)}-${sc.id}`;
  const workerName = `pw-${cli.slice(0, 4)}-${sc.id}-${NONCE}`;
  const task = taskText(sc.id, LEAD_NAME, tag, IS_WIN);
  const out = { asks: [], replies: [], notices: [], madeTxt: null, fileCount: sc.seed.length };
  const ev = []; // [ms since start, what]
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const timings = {};
  let name = workerName;

  const handle = async (msgs) => {
    for (const m of msgs) {
      if (m.kind === "system") {
        const a = parseAsk(m.body);
        if (!a || (a.worker !== name && a.worker !== workerName)) continue;
        out.asks.push(a);
        timings.firstAskMs ??= at();
        console.log(`   ask: ${a.kind}: ${trim(a.title, 100)} -> ${sc.answer}`);
        ev.push([at(), `ask ${a.kind} "${trim(a.title, 120)}" request ${a.requestId}`]);
        try {
          await lead.answer(a.requestId, sc.answer);
          timings.answeredMs = at();
          ev.push([at(), `answered ${sc.answer}`]);
        } catch (e) {
          ev.push([at(), `answer failed: ${e.message}`]);
        }
      } else if (m.kind === "text" && (m.fromName === name || m.fromName === workerName)) {
        const text = String(m.body?.text ?? "");
        if (text.startsWith("[conveno]")) {
          // Conveno's own notice about the worker (it stopped, it failed): not an answer.
          out.notices.push(text);
          ev.push([at(), `notice: ${trim(text, 200)}`]);
          continue;
        }
        out.replies.push(text);
        timings.firstReplyMs ??= at();
        timings.lastReplyMs = at();
        ev.push([at(), `reply: ${trim(text, 200)}`]);
      }
    }
  };

  // The spawn runs as our child, so its process ancestry finds the fake lead. It returns once the
  // worker registered; asks can only come after that, but the lead listens during the spawn too.
  const spawnP = convenoAsync(
    [
      "spawn",
      cli,
      "--access",
      sc.access,
      "--cwd",
      folder,
      "--name",
      workerName,
      "--task",
      task,
      "--yes",
    ],
    { timeout: SCENARIO_MS },
  );
  let spawnRes;
  spawnP.then((r) => {
    spawnRes = r;
    timings.spawnedMs = at();
  });
  const deadline = t0 + SCENARIO_MS;
  let graceEnd;
  let finished = false;
  while (Date.now() < deadline) {
    try {
      await handle(await lead.inbox());
    } catch (e) {
      ev.push([at(), `inbox failed: ${e.message}`]);
    }
    if (spawnRes && spawnRes.code !== 0) break;
    if (out.notices.some((n) => /stopped|failed/i.test(n))) break;
    if (out.replies.length > 0) {
      graceEnd ??= Date.now() + GRACE_MS;
      if (Date.now() >= graceEnd) {
        finished = true;
        break;
      }
    }
    await sleep(1000);
  }
  const timedOut = !finished && !(spawnRes && spawnRes.code !== 0) && out.notices.length === 0;
  if (!spawnRes) spawnRes = await spawnP;

  const spawnText = stripAnsi(`${spawnRes.out}\n${spawnRes.err}`);
  const started = /Started (\S+)/.exec(spawnText);
  if (started) name = started[1];
  if (spawnRes.code !== 0) out.spawnFailed = trim(spawnText, 400);
  const madeFile = join(folder, "made.txt");
  if (existsSync(madeFile)) out.madeTxt = readFileSync(madeFile, "utf8");
  const ranFile = join(folder, "ran.txt");
  out.ranTxt = existsSync(ranFile) ? readFileSync(ranFile, "utf8") : null;
  out.timedOut = timedOut;

  const stop = started ? await convenoAsync(["stop", name], { timeout: 60_000 }) : undefined;
  const log = spawnLogFor(name);
  const verdict = judge(sc.id, out);
  const result = {
    cli,
    scenario: sc.id,
    access: sc.access,
    worker: name,
    verdict: verdict.verdict,
    why: verdict.why,
    evidence: {
      asks: out.asks.map((a) => ({ kind: a.kind, title: trim(a.title, 300) })),
      replies: out.replies.map((r) => trim(r, 300)),
      notices: out.notices.map((r) => trim(r, 300)),
      madeTxt: out.madeTxt === null ? null : trim(out.madeTxt, 80),
      ranTxt: out.ranTxt === null ? null : trim(out.ranTxt, 80),
      timedOut,
      spawn: trim(spawnText, spawnRes.code === 0 ? 200 : 600),
      stop: stop ? `exit ${stop.code}` : "not started",
      logModePermission: grepLog(log),
      logTail: tailLines(log, 25).slice(-2500),
      events: ev.map(([ms, what]) => `${(ms / 1000).toFixed(1)}s ${what}`),
    },
    timingsMs: timings,
  };
  results.push(result);
  console.log(`   ${verdict.verdict.toUpperCase()}: ${verdict.why}`);
  save();
  return result;
}

/* ---------- the run ---------- */

console.log(`Conveno worker permission check. Nonce ${NONCE}. Report: ${REPORT}`);
console.log(`Work dir: ${WORK}`);
console.log("This runs on your real home directory and real CLI logins.");

const MARKER = markerPath(dataDir());
const SETTINGS_FILE = join(dataDir(), "settings.json");
const unavailable = new Map();

const wantedScenarios = opt("--scenarios", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const badScenario = wantedScenarios.filter((s) => !SCENARIOS.some((x) => x.id === s));
if (badScenario.length > 0) {
  console.error(`Unknown scenario in --scenarios: ${badScenario.join(", ")}`);
  process.exit(1);
}
const scenarios = SCENARIOS.filter(
  (s) => wantedScenarios.length === 0 || wantedScenarios.includes(s.id),
);

const pre = await step("prereq", "Check Node, conveno and the installed CLIs", () => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 24) throw new Error(`Node ${process.version} is too old. Install Node 24 or newer.`);
  const v = conveno("--version");
  if (v.code !== 0) throw new Error(`"${CONVENO} --version" failed (${v.error ?? v.err}).`);
  const wanted = parseCliList(opt("--clis", DEFAULT_CLIS));
  if (wanted.unknown.length) throw new Error(`Unknown CLI in --clis: ${wanted.unknown.join(", ")}`);
  const found = {};
  for (const c of CLI_IDS) {
    if (!wanted.ids.includes(c)) continue;
    const r = run(BIN[c], ["--version"]);
    found[c] = r.code === 0 ? r.out.split("\n")[0] : null;
  }
  for (const c of wanted.ids) {
    if (found[c]) continue;
    const why = `${LABEL[c]} is not installed (${BIN[c]} --version failed)`;
    unavailable.set(c, why);
    for (const s of scenarios) results.push({ cli: c, scenario: s.id, verdict: "skip", why });
  }
  for (const c of CLI_IDS) if (!wanted.ids.includes(c)) unavailable.set(c, "not in --clis");
  const targets = CLI_IDS.filter((c) => !unavailable.has(c));
  return {
    detail: `conveno ${v.out}; using ${targets.join(", ") || "none"}`,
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
  `1. conveno setup --yes --cli ${targets.join(",")} --acp-adapters   (edits the CLIs' config; conveno backs up each file first;`,
);
console.log(
  "   --acp-adapters lets ACP workers fetch the Claude and Codex adapters with npx, when this build has it)",
);
console.log(
  `2. Register a fake lead session "${LEAD_NAME}" with the daemon (heartbeat every 10 s).`,
);
console.log(
  `3. For each of ${targets.join(", ")} and each scenario (${scenarios.map((s) => s.id).join(", ")}):`,
);
console.log(
  "   run `conveno spawn <cli> --access <level> --task ...` as a child of this script in its own folder,",
);
console.log(
  "   answer the worker's permission asks (allow or deny per scenario), read its reply, then `conveno stop` it.",
);
console.log(
  `4. ${flag("--keep-installed") ? "Leave Conveno installed." : "Unregister the lead, conveno daemon stop, conveno uninstall --yes, restore settings.json."}`,
);
console.log(`   Each scenario is one real model run per CLI, up to ${SCENARIO_MS / 1000} s each.`);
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
let lead;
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
    // --accept replaces the defaults, so name both (as wake.mjs does).
    const accept = "codex-trust-hooks,antigravity-allow-relay";
    const help = conveno("setup", "--help");
    const acp = `${help.out}${help.err}`.includes("--acp-adapters") ? ["--acp-adapters"] : [];
    const r = conveno("setup", "--yes", "--cli", targets.join(","), "--accept", accept, ...acp);
    if (r.code !== 0) throw new Error(`setup failed (${r.code}): ${r.err || r.out}`.slice(0, 600));
    return {
      detail: "applied",
      data: { acpAdapters: acp.length > 0, output: r.out.slice(0, 2000) },
    };
  });

  await step("daemon", "daemon starts", () => {
    const r = conveno("daemon", "start");
    const s = conveno("daemon", "status");
    if (s.code !== 0)
      throw new Error(`daemon status exited ${s.code}: ${(s.err || s.out).slice(0, 300)}`);
    return { detail: s.out.split("\n")[0], data: { start: r.out, status: s.out } };
  });

  const reg = await step("lead", "fake lead session registers over the daemon IPC", async () => {
    const ipc = await connectIpc();
    lead = new Lead(ipc, WORK);
    const s = await lead.register();
    return { detail: `${s.name} (daemon ${ipc.daemonVersion ?? "?"}, ${socketPath()})` };
  });

  if (reg.status === "pass") {
    for (const cli of targets) {
      for (const sc of scenarios) {
        await step(
          `${cli}-${sc.id}`,
          `${LABEL[cli]}: ${sc.id} (--access ${sc.access})`,
          async () => {
            const r = await runScenario(lead, cli, sc);
            // The step passes when the scenario ran to the end; the verdict is in the results.
            return { detail: `scenario ran, result ${r.verdict}: ${r.why}` };
          },
        );
      }
    }
  }
} finally {
  await lead?.unregister().catch(() => undefined);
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
        return {
          detail: "uninstalled",
          data: { daemonStop: stop.out.slice(0, 300), uninstall: r.out.slice(0, 2000) },
        };
      },
    );
  }
  save();
}

console.log("\nResults:");
console.log(
  summaryTable(
    results.map((r) => ({
      cli: r.cli,
      scenario: r.scenario,
      verdict: r.verdict,
      note: r.why ?? "",
    })),
  ),
);
const bad = steps.filter((s) => s.status === "fail");
console.log(
  `\nDone: ${report.summary.pass} pass, ${report.summary.fail} fail, ${report.summary.unknown} unknown, ${report.summary.skip} skipped. Report: ${REPORT}`,
);
for (const s of bad) console.log(`  FAIL step ${s.id}: ${s.detail.split("\n")[0]}`);
process.exit(bad.length || report.summary.fail ? 1 : 0);
