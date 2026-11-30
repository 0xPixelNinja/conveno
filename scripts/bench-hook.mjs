// Times `conveno hook <cli> <event>` end to end and prints the median, p99 and the extremes.
//
//   node scripts/bench-hook.mjs [--runs 50] [--cli claude] [--event Stop] [--bin conveno]
//                               [--no-session] [--keep]
//
// The benchmark starts its own daemon in a scratch data directory (never your real one), registers
// a session for this process by running `conveno mcp` as a child, then runs the hook N times as a
// child of this process, the way a CLI would run it. `--no-session` skips the registration to time
// the case where the hook has no session of its own. It needs an installed `conveno` on PATH (or
// `--bin <path>`), and a stdin payload is sent as the CLI would send it.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const runs = Math.max(1, Number(opt("runs", "50")));
const cli = opt("cli", "claude");
const event = opt("event", "Stop");
const bin = opt("bin", "conveno");
const withSession = !args.includes("--no-session");
const win = process.platform === "win32";

const dir = mkdtempSync(join(tmpdir(), "conveno-bench-"));
// The data directory is LOCALAPPDATA on Windows, XDG_DATA_HOME on Linux. macOS keeps it under HOME.
const env = { ...process.env, LOCALAPPDATA: dir, XDG_DATA_HOME: dir };
if (process.platform === "darwin") env.HOME = dir;

/** Spawn `conveno <argv>`. On Windows `conveno` is a .cmd shim, which only cmd.exe can run. */
function launch(argv, stdio) {
  if (win) {
    return spawn("cmd.exe", ["/d", "/s", "/c", `${bin} ${argv.join(" ")}`], {
      env,
      stdio,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(bin, argv, { env, stdio });
}

function once(argv, input) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = launch(argv, ["pipe", "pipe", "pipe"]);
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.resume();
    child.on("close", (code) => resolve({ ms: performance.now() - t0, code, out }));
    child.stdin.end(input);
  });
}

const percentile = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

let mcp;
try {
  const start = await once(["daemon", "start"], "");
  if (start.code !== 0) throw new Error(`conveno daemon start failed (exit ${start.code})`);

  if (withSession) {
    mcp = launch(["mcp", cli], ["pipe", "pipe", "ignore"]);
    mcp.stdout.resume();
    const send = (msg) => mcp.stdin.write(`${JSON.stringify(msg)}\n`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bench", version: "0" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    // Give the session time to register.
    await new Promise((r) => setTimeout(r, 3_000));
  }

  const payload = JSON.stringify({ session_id: "bench", hook_event_name: event });
  const hook = ["hook", cli, event];
  for (let i = 0; i < 3; i++) await once(hook, payload); // warm up the file cache
  const times = [];
  for (let i = 0; i < runs; i++) times.push((await once(hook, payload)).ms);
  times.sort((a, b) => a - b);
  const median = percentile(times, 50);
  const fmt = (ms) => `${(ms / 1000).toFixed(3)} s`;
  console.log(
    `hook ${cli} ${event}, ${runs} runs, ${withSession ? "with a session" : "no session"} on ${process.platform}`,
  );
  console.log(`  median ${fmt(median)}`);
  console.log(`  p99    ${fmt(percentile(times, 99))}`);
  console.log(`  min    ${fmt(times[0])}   max ${fmt(times[times.length - 1])}`);
  console.log(`  over 1 s: ${times.filter((t) => t > 1000).length}`);
} finally {
  if (mcp) {
    // Close its stdin so the MCP server ends and unregisters. Killing only the cmd.exe shim would
    // leave the server running, and it would start a daemon again after the one below stops.
    const exited = new Promise((r) => mcp.once("close", r));
    mcp.stdin.end();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 3_000))]);
    mcp.kill();
  }
  await once(["daemon", "stop"], "").catch(() => undefined);
  if (!args.includes("--keep")) rmSync(dir, { recursive: true, force: true });
}
