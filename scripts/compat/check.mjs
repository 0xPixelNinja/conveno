// biome-ignore-all lint/suspicious/noUndeclaredEnvVars: a script run by hand or by a workflow, not a turbo task
// Contract check for one CLI: `node scripts/compat/check.mjs <cli> [result.json] [--install]`.
// Needs `pnpm build` first. With --install it installs the latest release first (install.mjs),
// otherwise the CLI must be on PATH already. Uses a throwaway HOME, makes no model call, signs
// in nowhere and reads no credential file.
//
// Steps, each recorded in the result:
//   install    the vendor's installer ran (only with --install)
//   version    `<cli> --version` prints a version
//   init       `conveno init --yes` configures it
//   doctor     `conveno doctor` reads back what init wrote, and sees the CLI and its version
//   mcp        the CLI's own command lists the conveno server (and, where it can, starts it)
//   hooks      the CLI accepts the hooks file (where it has a check that needs no sign-in)
//   uninstall  `conveno uninstall --yes` puts every file back as it was
//
// The exit code is 1 when a step failed. The result file holds the CLI, OS, version, whether it
// passed, the first failed step and an excerpt of each step's output.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { installCli } from "./install.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const convenoBin = join(root, "packages", "cli", "dist", "bin.js");
const win = process.platform === "win32";
const OS =
  { win32: "windows", darwin: "macos", linux: "linux" }[process.platform] ?? process.platform;

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const installFirst = process.argv.includes("--install");
const cli = args[0];
const outFile = args[1];
const BINARY = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  copilot: "copilot",
  cursor: "cursor-agent",
  antigravity: "agy",
  grok: "grok",
};
const binary = BINARY[cli];
if (!binary) {
  console.error(`usage: check.mjs <${Object.keys(BINARY).join("|")}> [result.json]`);
  process.exit(2);
}

// A throwaway HOME. Credentials in the environment are dropped, so no CLI can sign in with them.
const home = mkdtempSync(join(tmpdir(), "conveno-compat-"));
const proj = join(home, "project");
mkdirSync(proj, { recursive: true });
const env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: "1", CI: "1" };
for (const k of Object.keys(env)) {
  if (/(API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(k)) delete env[k];
  if (k.startsWith("XDG_")) delete env[k];
}
env.DISABLE_AUTOUPDATER = "1";
// Codex on Windows finds its folder from the profile API, not USERPROFILE.
env.CODEX_HOME = join(home, ".codex");
const dataDir = win
  ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "conveno")
  : process.platform === "darwin"
    ? join(home, "Library", "Application Support", "conveno")
    : join(home, ".local", "share", "conveno");

// ----- helpers -----

const MAX_EXCERPT = 3000;
const excerpt = (text) => {
  const t = text.replaceAll(home, "<home>").replace(/\r/g, "").trim();
  return t.length > MAX_EXCERPT ? `...${t.slice(-MAX_EXCERPT)}` : t;
};

/** Runs a program and waits. Output is stdout and stderr together. */
function run(command, args, { cwd = proj, timeoutMs = 120_000, extraEnv = {} } = {}) {
  const r = spawnSync(command, args, {
    cwd,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    // The CLIs installed by npm are .cmd shims on Windows, which only a shell can start. The
    // arguments here never contain spaces.
    shell: win && command !== process.execPath,
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { code: r.status, out, timedOut: r.error?.code === "ETIMEDOUT", error: r.error };
}

const conveno = (args, opts) => run(process.execPath, [convenoBin, ...args], opts);
const vendor = (args, opts) => run(binary, args, opts);

/** Starts a program and resolves with its output once `done(output)` is true or time runs out. */
function runUntil(command, args, { done, timeoutMs = 90_000, extraEnv = {}, poll }) {
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd: proj,
      env: { ...env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
      shell: win,
      windowsHide: true,
    });
    let out = "";
    const take = (d) => {
      out += d;
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let finished = false;
    const finish = (reason) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      clearTimeout(limit);
      if (win) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      else child.kill("SIGKILL");
      resolveRun({ out, reason, extra: poll ? poll() : "" });
    };
    const timer = setInterval(() => {
      const extra = poll ? poll() : "";
      if (done(out, extra)) finish("done");
    }, 500);
    const limit = setTimeout(() => finish("timeout"), timeoutMs);
    child.on("exit", () => finish("exit"));
    child.on("error", () => finish("error"));
  });
}

/** The text of a file, or "" when it is missing or busy (a CLI still writing a log on Windows). */
const readText = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function newestManifest() {
  const dir = join(dataDir, "backups");
  if (!existsSync(dir)) return undefined;
  const names = readdirSync(dir).sort();
  const last = names[names.length - 1];
  return last ? join(dir, last, "manifest.json") : undefined;
}

// ----- steps -----

const steps = [];
let version;
let failedStep;
let initOk = false;

async function step(name, fn) {
  let ok = false;
  let detail = "";
  try {
    const r = await fn();
    ok = r.ok;
    detail = r.detail ?? "";
  } catch (e) {
    detail = `the check itself crashed: ${e instanceof Error ? e.message : String(e)}`;
  }
  steps.push({ name, ok, detail: excerpt(detail) });
  if (!ok && !failedStep) failedStep = name;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) console.log(excerpt(detail).replace(/^/gm, "     "));
}

const skip = (name, why) => {
  steps.push({ name, ok: true, skipped: true, detail: why });
  console.log(`skip ${name}: ${why}`);
};

// Each CLI's own commands. Both return `{ ok, detail }`.
const VENDOR = {
  claude: {
    async mcp() {
      const r = vendor(["mcp", "list"]);
      return { ok: /conveno[^\n]*Connected/.test(r.out), detail: r.out };
    },
    async hooks() {
      // Not signed in, `claude -p` stops before any model call, but it loads and validates the
      // settings and runs the SessionStart and UserPromptSubmit hooks on the way.
      const log = join(home, "claude-debug.log");
      const r = vendor(["-p", "hi", "--debug-file", log]);
      const dbg = readText(log);
      const bad = /entries were skipped|Invalid setting skipped|Invalid command hook/i.test(
        r.out + dbg,
      );
      const ran =
        /Hooks: SessionStart[^\n]*finished/.test(dbg) &&
        /Hooks: UserPromptSubmit[^\n]*finished/.test(dbg);
      const lines = dbg.split("\n").filter((l) => /hook/i.test(l) && !/SessionEnd/.test(l));
      return {
        ok: !bad && ran,
        detail: `${r.out}\n${lines.slice(-12).join("\n")}`,
      };
    },
  },
  codex: {
    async mcp() {
      const r = vendor(["mcp", "list"]);
      return { ok: /^conveno\s.*\benabled\b/m.test(r.out), detail: r.out };
    },
    async hooks() {
      // The app server's `hooks/list` loads hooks.json the way a session does and reports errors.
      const result = await codexHooksList();
      const mine = result.hooks.filter((h) => /hook codex /.test(h.command ?? ""));
      const events = new Set(mine.map((h) => h.eventName));
      return {
        ok:
          result.errors.length === 0 &&
          events.has("sessionStart") &&
          events.has("userPromptSubmit"),
        detail: JSON.stringify(
          {
            errors: result.errors,
            warnings: result.warnings,
            conveno: mine.map((h) => h.eventName),
          },
          null,
          1,
        ),
      };
    },
  },
  copilot: {
    async mcp() {
      const list = vendor(["mcp", "list"]);
      const get = vendor(["mcp", "get", "conveno"]);
      return {
        ok: /\bconveno\b/.test(list.out) && /Status:\s*Enabled/i.test(get.out),
        detail: `${list.out}\n${get.out}`,
      };
    },
    async hooks() {
      // Pointed at a closed local port in offline mode, `copilot -p` starts a session, runs the
      // sessionStart and userPromptSubmitted hooks and fails to reach a model. Nothing is sent.
      const logDir = join(home, "copilot-logs");
      const count = () => {
        if (!existsSync(logDir)) return 0;
        let n = 0;
        for (const f of readdirSync(logDir)) {
          const text = readText(join(logDir, f));
          n += (text.match(/"event_type":"hook\.end"/g) ?? []).length;
        }
        return n;
      };
      const r = await runUntil(binary, ["-p", "hi", "--log-level", "debug", "--log-dir", logDir], {
        done: (_o, extra) => Number(extra) >= 2,
        poll: () => String(count()),
        timeoutMs: 120_000,
        extraEnv: {
          COPILOT_OFFLINE: "true",
          COPILOT_PROVIDER_BASE_URL: "http://127.0.0.1:9",
          COPILOT_PROVIDER_TYPE: "openai",
          COPILOT_PROVIDER_API_KEY: "unused",
          COPILOT_MODEL: "unused",
        },
      });
      const ended = count();
      return {
        ok: ended >= 2 && !/hook[^\n]*(invalid|schema|failed to (load|parse))/i.test(r.out),
        detail: `hook.end events in the log: ${ended} (${r.reason})\n${r.out}`,
      };
    },
  },
  opencode: {
    async mcp() {
      // The first `opencode mcp list` after the background server starts prints "No MCP servers
      // configured" in 2.4.3 even for a loaded `mcp.servers` entry: the server answers before the
      // configured servers register, and the second run shows them connected. So the check reads
      // the configuration OpenCode loads.
      const r = vendor(["debug", "config", "--standalone"]);
      return { ok: r.code === 0 && /"conveno"\s*:/.test(r.out), detail: r.out };
    },
    hooks: null,
  },
  cursor: {
    async mcp() {
      // Not from the home folder: there the user and project configs are the same file.
      const r = vendor(["mcp", "list"]);
      return { ok: /conveno:\s*ready/.test(r.out), detail: r.out };
    },
    async hooks() {
      // cursor-agent has no command that loads hooks without a sign-in: check the file it reads.
      const file = join(home, ".cursor", "hooks.json");
      if (!existsSync(file)) return { ok: false, detail: `${file} is missing` };
      const json = JSON.parse(readFileSync(file, "utf8"));
      const commands = Object.values(json.hooks ?? {})
        .flat()
        .map((h) => h?.command ?? "");
      return {
        ok: json.version === 1 && commands.some((c) => /hook cursor /.test(c)),
        detail: JSON.stringify(json, null, 1),
      };
    },
  },
  antigravity: {
    async mcp() {
      const r = vendor(["mcp", "list"]);
      return { ok: /conveno\s+stdio\s+enabled/.test(r.out), detail: r.out };
    },
    async hooks() {
      // Without a sign-in, `agy -p` waits for one, but loads hooks.json first and logs it.
      const log = join(home, "agy.log");
      const r = await runUntil(binary, ["-p", "hi", "--log-file", log], {
        done: (_o, extra) => /loaded \d+ named hooks/.test(extra),
        poll: () => readText(log),
        timeoutMs: 60_000,
      });
      const text = readText(log);
      const loaded = /loaded ([1-9]\d*) named hooks/.exec(text);
      const hookLines = text.split("\n").filter((l) => /hook/i.test(l));
      const bad = hookLines.some((l) => /\b(error|failed|invalid)\b/i.test(l));
      // The output of `agy -p` is a sign-in prompt with a one-time URL: leave it out.
      return {
        ok: Boolean(loaded) && !bad,
        detail: `(${r.reason})\n${hookLines.slice(-8).join("\n")}`,
      };
    },
  },
  grok: {
    async mcp() {
      const list = vendor(["mcp", "list"]);
      const doctor = vendor(["mcp", "doctor"]);
      return {
        ok:
          /\bconveno\b/.test(list.out) &&
          /handshake OK/.test(doctor.out) &&
          /tools discovered/.test(doctor.out) &&
          /\b0 failing\b/.test(doctor.out),
        detail: `${list.out}\n${doctor.out}`,
      };
    },
    hooks: null,
  },
};

/** Starts `codex app-server` on stdio and asks it for the hooks it loaded. */
function codexHooksList() {
  return new Promise((resolveList, reject) => {
    const child = spawn(binary, ["app-server"], {
      cwd: proj,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      shell: win,
      windowsHide: true,
    });
    let buf = "";
    const stop = () => {
      if (win) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      else child.kill("SIGKILL");
    };
    const limit = setTimeout(() => {
      stop();
      reject(new Error("codex app-server did not answer hooks/list in 60 s"));
    }, 60_000);
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.stdout.on("data", (d) => {
      buf += d;
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.id === 1) {
          send({ method: "initialized" });
          send({ id: 2, method: "hooks/list", params: { cwds: [proj] } });
        } else if (m.id === 2) {
          clearTimeout(limit);
          stop();
          if (m.error) return reject(new Error(`hooks/list: ${JSON.stringify(m.error)}`));
          const entry = m.result?.data?.[0] ?? {};
          resolveList({
            hooks: entry.hooks ?? [],
            warnings: entry.warnings ?? [],
            errors: entry.errors ?? [],
          });
        }
      }
    });
    child.on("error", (e) => reject(e));
    send({
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "conveno-compat", title: null, version: "0" },
        capabilities: null,
      },
    });
  });
}

/** Stops what the CLIs started in the throwaway HOME, writes the result and exits. */
function finish() {
  if (!installFailed) {
    conveno(["daemon", "stop"], { timeoutMs: 20_000 });
    if (cli === "opencode") vendor(["service", "stop"], { timeoutMs: 20_000 });
  }
  // Whatever the CLIs started in the throwaway HOME ends here.
  const ok = steps.every((s) => s.ok);
  const result = {
    cli,
    os: OS,
    version,
    ok,
    ...(failedStep ? { failedCheck: failedStep } : {}),
    steps,
  };
  if (outFile) writeFileSync(outFile, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`${cli} ${version ?? "?"} on ${OS}: ${ok ? "pass" : `FAIL at ${failedStep}`}`);
  process.exit(ok ? 0 : 1);
}

// ----- the run -----

let installFailed = false;

const vendorChecks = VENDOR[cli];

if (installFirst) {
  await step("install", async () => {
    const dirs = installCli(cli);
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    env[key] = [...dirs, env[key]].join(delimiter);
    return { ok: true, detail: `PATH += ${dirs.join(", ")}` };
  });
  if (failedStep) {
    installFailed = true;
    finish();
  }
}

await step("version", async () => {
  const r = vendor(["--version"]);
  version = /\d+\.\d+\.\d+\S*/.exec(r.out)?.[0]?.replace(/\.$/, "");
  return { ok: Boolean(version), detail: r.out };
});

if (!existsSync(convenoBin)) {
  console.error(`${convenoBin} is missing: run pnpm build first`);
  process.exit(2);
}

await step("init", async () => {
  const r = conveno(["init", "--yes", "--cli", cli]);
  const manifestFile = newestManifest();
  const entries = manifestFile ? JSON.parse(readFileSync(manifestFile, "utf8")).entries : [];
  initOk = r.code === 0 && entries.some((e) => e.cli === cli);
  return {
    ok: initOk,
    detail: `exit ${r.code}\n${r.out}\nchanged: ${entries.map((e) => e.path).join(", ")}`,
  };
});

if (initOk) {
  await step("doctor", async () => {
    const r = conveno(["doctor"]);
    const row = r.out.split("\n").find((l) => new RegExp(`^\\s*\\S+\\s+${cli}\\s`).test(l)) ?? "";
    const good = row !== "" && !/not configured|needs update|not found on PATH/.test(row);
    return { ok: r.code === 0 && good, detail: `exit ${r.code}\nrow: ${row}\n${r.out}` };
  });

  await step("mcp", () => vendorChecks.mcp());
  if (vendorChecks.hooks) await step("hooks", () => vendorChecks.hooks());
  else
    skip("hooks", "Conveno installs no hooks for this CLI; messages come through the inbox tool");
} else {
  for (const name of ["doctor", "mcp", "hooks"]) skip(name, "init did not finish");
}

await step("uninstall", async () => {
  const manifestFile = newestManifest();
  const entries = manifestFile ? JSON.parse(readFileSync(manifestFile, "utf8")).entries : [];
  // The hash of each file as it was before init, read before uninstall can remove the backups,
  // and whether the CLI rewrote the file since init (Claude Code keeps rewriting ~/.claude.json).
  // Uninstall restores an untouched file byte for byte, and takes only Conveno's own entries out
  // of a file that changed.
  const before = new Map();
  const touched = new Set();
  for (const e of entries) {
    if (existsSync(e.path) && e.afterSha256 && sha256(e.path) !== e.afterSha256) {
      touched.add(e.path);
    }
    if (e.backup === null || e.backup === undefined) continue;
    const backup = isAbsolute(e.backup) ? e.backup : join(dirname(manifestFile), e.backup);
    before.set(e.path, existsSync(backup) ? sha256(backup) : undefined);
  }
  const r = conveno(["uninstall", "--yes"]);
  const problems = [];
  for (const e of entries) {
    if (touched.has(e.path)) {
      const left = existsSync(e.path) ? readFileSync(e.path, "utf8") : "";
      if (left.includes(`--cli ${cli}`) || left.includes(`hook ${cli} `)) {
        problems.push(`${e.path} still has Conveno's entry`);
      }
    } else if (!before.has(e.path)) {
      if (existsSync(e.path)) problems.push(`${e.path} still exists, it did not exist before init`);
    } else if (!existsSync(e.path)) problems.push(`${e.path} is missing`);
    else if (sha256(e.path) !== before.get(e.path))
      problems.push(`${e.path} differs from before init`);
  }
  return {
    ok: r.code === 0 && entries.length > 0 && problems.length === 0,
    detail: `exit ${r.code}\n${r.out}\n${problems.join("\n")}`,
  };
});

finish();
