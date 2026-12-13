// Real flow: pack the CLI like a release, install it globally into a temp prefix, run a local
// self-hosted relay (workerd) and a stand-in account server, start two "computers" (own HOME and
// data dir each), link them with `conveno devices link` and `approve`, then send a message from a
// session on one to a session on the other. Run after `pnpm build`: `pnpm smoke:flow`.
//
// Everything lives under one temp directory (TMPDIR is honoured) that is removed at the end, and
// every process it starts is stopped first.
import { spawn } from "node:child_process";
import { createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dataDir } from "../packages/core/src/paths.ts";
import { planSpawn } from "../packages/core/src/win-spawn.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";
const log = (msg) => console.log(`flow: ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class FlowError extends Error {}
const check = (cond, msg) => {
  if (!cond) throw new FlowError(msg);
};

const ISSUER = "https://accounts.flow.test";
const KID = "flow-key";
const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

/** Run a command to completion. Windows .cmd shims go through cmd.exe via planSpawn. */
function run(command, args, { cwd, env = process.env, timeout = 120_000, input } = {}) {
  const plan = planSpawn(command, args, { env });
  return new Promise((done) => {
    const child = spawn(plan.file, plan.args, {
      cwd,
      env,
      windowsHide: true,
      ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeout);
    child.stdout.on("data", (c) => {
      stdout += c;
    });
    child.stderr.on("data", (c) => {
      stderr += c;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      done({ code: -1, stdout, stderr: `${stderr}${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? -1, stdout, stderr, timedOut });
    });
    child.stdin.end(input ?? "");
  });
}

async function mustRun(label, command, args, opts) {
  const r = await run(command, args, opts);
  if (r.code !== 0) {
    throw new FlowError(
      `${label} failed (exit ${r.code}${r.timedOut ? ", timed out" : ""})\n${r.stdout}\n${r.stderr}`.trim(),
    );
  }
  return r;
}

/** The stand-in account service: issues relay access tokens and answers the link calls. */
async function startAccount() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = {
    ...createPublicKey(privateKey).export({ format: "jwk" }),
    kid: KID,
    alg: "EdDSA",
    use: "sig",
  };
  const logins = new Map();
  const seen = [];
  const token = (refresh) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      sub: "flow-user",
      iss: ISSUER,
      aud: "conveno",
      plan: "pro",
      rep: 0,
      iat: now,
      exp: now + 600,
      ...(logins.get(refresh)?.did ? { did: logins.get(refresh).did } : {}),
    };
    const data = `${b64({ alg: "EdDSA", kid: KID })}.${b64(claims)}`;
    return `${data}.${sign(null, Buffer.from(data), privateKey).toString("base64url")}`;
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const refresh = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      seen.push(`${req.method} ${url.pathname}`);
      const send = (status, value) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(value === undefined ? "" : JSON.stringify(value));
      };
      if (url.pathname === "/jwks") return send(200, { keys: [jwk] });
      if (!logins.has(refresh)) return send(401, { error: "unknown login" });
      if (url.pathname === "/api/auth/token") return send(200, { token: token(refresh) });
      if (url.pathname === "/api/device/bind") {
        logins.get(refresh).did = JSON.parse(body).deviceId;
        return send(200, { ok: true, deviceId: logins.get(refresh).did });
      }
      if (url.pathname === "/api/device/link-request") {
        if (req.method === "POST") return send(200, { web: false });
        if (req.method === "DELETE") return send(204);
        return send(200, { state: "waiting" });
      }
      return send(404, { error: `not stood in for: ${url.pathname}` });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    port,
    seen,
    url: `http://127.0.0.1:${port}`,
    addLogin: (refresh) => logins.set(refresh, {}),
    close: () => new Promise((r) => server.close(r)),
  };
}

/** The self-host relay: the shipped workerd config on a free port, trusting the stand-in account. */
async function startRelay(work, account) {
  const relayDir = join(root, "packages", "relay");
  const bundle = join(relayDir, "dist", "index.js");
  check(existsSync(bundle), "no packages/relay/dist/index.js, run pnpm build first");
  const workerd = createRequire(join(relayDir, "package.json"))("workerd").default;
  const dir = join(work, "relay");
  mkdirSync(dir);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  let config = readFileSync(join(relayDir, "self-host", "workerd.capnp"), "utf8");
  for (const [from, to] of [
    ['address = "127.0.0.1:8787"', `address = "127.0.0.1:${port}"`],
    ['allow = ["public"]', 'allow = ["public", "local"]'],
    ['embed "../dist/index.js"', 'embed "index.js"'],
  ]) {
    check(config.includes(from), `workerd.capnp no longer has ${from}`);
    config = config.replace(from, to);
  }
  writeFileSync(join(dir, "workerd.capnp"), config);
  copyFileSync(bundle, join(dir, "index.js"));
  const child = spawn(
    workerd,
    ["serve", join(dir, "workerd.capnp"), `--directory-path=data=${dir}`],
    {
      env: {
        ...process.env,
        ACCOUNT_JWKS_URL: `${account.url}/jwks`,
        ACCOUNT_ISSUER: ISSUER,
      },
      stdio: ["ignore", "ignore", "inherit"],
      windowsHide: true,
    },
  );
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) {
        return { child, url: `ws://127.0.0.1:${port}/v1/connect` };
      }
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  child.kill();
  throw new FlowError("workerd did not start");
}

const stopProc = async (child) => {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((r) => child.once("exit", r));
  child.kill();
  await Promise.race([exited, sleep(5_000)]);
};

/** Pack the CLI as `pnpm pack` does for a release and install it globally into `prefix`. */
async function installCli(work) {
  const cli = join(root, "packages", "cli");
  check(existsSync(join(cli, "dist", "bin.js")), "no dist/bin.js, run pnpm build first");
  const tarballs = join(work, "tarballs");
  mkdirSync(tarballs);
  await mustRun("pnpm pack", "pnpm", ["pack", "--pack-destination", tarballs], { cwd: cli });
  const tgz = readdirSync(tarballs).filter((f) => f.endsWith(".tgz"));
  check(tgz.length === 1, `expected 1 tarball, got ${tgz.length}`);
  const prefix = join(work, "prefix");
  mkdirSync(prefix);
  await mustRun(
    "npm install -g",
    "npm",
    [
      "install",
      "-g",
      "--prefix",
      prefix,
      "--no-audit",
      "--no-fund",
      "--loglevel=error",
      join(tarballs, tgz[0]),
    ],
    { cwd: work, timeout: 300_000 },
  );
  const pkg = join(win ? prefix : join(prefix, "lib"), "node_modules", "@conveno", "cli");
  check(existsSync(join(pkg, "dist", "bin.js")), `the installed package is missing: ${pkg}`);
  const bin = win ? join(prefix, "conveno.cmd") : join(prefix, "bin", "conveno");
  check(existsSync(bin), `the installed command is missing: ${bin}`);
  return { bin, pkg };
}

/** One computer: its own HOME, data dir, runtime dir and login, and the same relay and account. */
function makeComputer(work, name, urls, account) {
  const home = join(work, name, "home");
  const xdgRuntime = join(work, name, "run");
  const localAppData = join(home, "AppData", "Local");
  const xdgData = join(home, ".local", "share");
  for (const d of [home, xdgRuntime, localAppData, xdgData]) mkdirSync(d, { recursive: true });
  const env = {
    ...process.env,
    CONVENO_NO_LOGIN_START: "1",
    HOME: home,
    USERPROFILE: home,
    XDG_DATA_HOME: xdgData,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_RUNTIME_DIR: xdgRuntime,
    LOCALAPPDATA: localAppData,
    APPDATA: join(home, "AppData", "Roaming"),
    USERNAME: `flow${randomBytes(4).toString("hex")}`,
    NO_COLOR: "1",
    CI: "1",
    CONVENO_TELEMETRY: "0",
    CONVENO_NO_UPDATE_CHECK: "1",
    CONVENO_API_URL: account.url,
    CONVENO_RELAY_URL: urls.relay,
  };
  for (const k of [
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "OPENCODE_CONFIG",
    "CONVENO_ASCII",
  ])
    delete env[k];
  const data = dataDir(process.platform, env, home);
  mkdirSync(data, { recursive: true });
  const refreshToken = `refresh-${name}-${randomBytes(8).toString("hex")}`;
  account.addLogin(refreshToken);
  writeFileSync(
    join(data, "account.json"),
    JSON.stringify({ accessToken: "stale", refreshToken, expiresAt: 0, apiBase: account.url }),
  );
  const cwd = join(work, name, name === "a" ? "alpha" : "beta");
  mkdirSync(cwd);
  return { name, home, env, cwd, bin: urls.bin, pkg: urls.pkg };
}

const conveno = (c, args, opts) =>
  mustRun(`${c.name}: conveno ${args.join(" ")}`, c.bin, args, {
    cwd: c.home,
    env: c.env,
    ...opts,
  });

/**
 * Run `conveno devices link|approve` with the terminal stand-in, answering `y` to each question.
 * Resolves with the exit code, the output and the comparison the command showed.
 */
function interactive(c, sub, timeout = 90_000) {
  const script = join(c.pkg, "dist", "bin.js");
  const preload = pathToFileURL(join(root, "scripts", "real-flow-tty.mjs")).href;
  const child = spawn(process.execPath, ["--import", preload, script, "devices", sub], {
    cwd: c.home,
    env: c.env,
    windowsHide: true,
  });
  let out = "";
  let answered = 0;
  const onData = (d) => {
    out += d;
    const asked = out.match(/\[y\/N\]/g)?.length ?? 0;
    while (answered < asked) {
      answered++;
      child.stdin.write("y\n");
    }
    if (/Linked\.|is linked\.|Linking did not finish|Nothing got linked/.test(out))
      child.stdin.end();
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const done = new Promise((resolveDone) => {
    const timer = setTimeout(() => child.kill(), timeout);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveDone({ code: code ?? -1, out });
    });
  });
  return { done };
}

/** The line under "... number" in what `devices link` or `approve` printed. */
function numberShown(out) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => /shows? (a|this) number/.test(l));
  return at < 0
    ? undefined
    : lines
        .slice(at + 1)
        .find((l) => l.trim() !== "")
        ?.trim();
}

// `ownHost`: run under a node process that stays, so the session has its own host and is a new session.
async function openSession(c, { cwd = c.cwd, ownHost = false } = {}) {
  const sdk = [join(c.pkg, "node_modules"), join(c.pkg, "..", "..")]
    .map((d) => join(d, "@modelcontextprotocol", "sdk", "dist", "esm"))
    .find((d) => existsSync(d));
  check(sdk, "the installed MCP SDK was not found");
  const holder = join(c.home, "holder.mjs");
  if (ownHost) {
    writeFileSync(
      holder,
      [
        'import { spawn } from "node:child_process";',
        'const win = process.platform === "win32";',
        `const bin = win ? '"' + process.env.HOLD_BIN + '"' : process.env.HOLD_BIN;`,
        'spawn(bin, ["mcp", "--cli", "claude"], { stdio: "inherit", shell: win }).on("exit", (c) => process.exit(c ?? 1));',
        "",
      ].join("\n"),
    );
  }
  const { Client } = await import(pathToFileURL(join(sdk, "client", "index.js")).href);
  const { StdioClientTransport } = await import(
    pathToFileURL(join(sdk, "client", "stdio.js")).href
  );
  const transport = new StdioClientTransport({
    command: ownHost ? process.execPath : c.bin,
    args: ownHost ? [holder] : ["mcp", "--cli", "claude"],
    env: Object.fromEntries(
      Object.entries({ ...c.env, ...(ownHost ? { HOLD_BIN: c.bin } : {}) }).filter(
        ([, v]) => v !== undefined,
      ),
    ),
    cwd,
    stderr: "pipe",
  });
  const client = new Client({ name: "real-flow", version: "0.0.0" });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    check(!r.isError, `${c.name}: ${name} failed: ${JSON.stringify(r.content)}`);
    return r.content?.[0]?.text ?? "";
  };
  const me = /Name: (\S+)/.exec(await call("whoami"))?.[1];
  check(me, `${c.name}: whoami named no session`);
  return { me, call, close: () => client.close().catch(() => {}) };
}

async function waitFor(what, fn, timeout = 60_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new FlowError(`timed out waiting for ${what}`);
    await sleep(500);
  }
}

async function main(work) {
  const account = await startAccount();
  let relay;
  const computers = [];
  const sessions = [];
  try {
    log("packing and installing the CLI");
    const { bin, pkg } = await installCli(work);
    relay = await startRelay(work, account);
    log(`relay up at ${relay.url}`);

    const urls = { relay: relay.url, bin, pkg };
    const [a, b] = ["a", "b"].map((n) => makeComputer(work, n, urls, account));
    computers.push(a, b);
    for (const c of computers) {
      await conveno(c, ["daemon", "start"]);
      const status = await conveno(c, ["daemon", "status"]);
      check(/daemon running/.test(status.stdout), `${c.name}: ${status.stdout}`);
    }
    log("two background services running");

    // The new computer (b) asks; the one already in the list (a) answers.
    await waitFor("a to reach the relay", async () => {
      const r = await run(a.bin, ["devices"], { cwd: a.home, env: a.env });
      return /computer list:/.test(r.stdout);
    });
    const linking = interactive(b, "link");
    const approving = interactive(a, "approve");
    const [linked, approved] = await Promise.all([linking.done, approving.done]);
    check(linked.code === 0, `b link exited ${linked.code}:\n${linked.out}`);
    check(approved.code === 0, `a approve exited ${approved.code}:\n${approved.out}`);
    const [onB, onA] = [numberShown(linked.out), numberShown(approved.out)];
    check(onA && onA === onB, `numbers differ: a "${onA}", b "${onB}"`);
    check(/Linked\./.test(linked.out), `b did not report Linked:\n${linked.out}`);
    log(`both showed "${onA}" and ended linked`);

    for (const c of computers) {
      const r = await waitFor(`${c.name} to list two computers`, async () => {
        const out = (await run(c.bin, ["devices"], { cwd: c.home, env: c.env })).stdout;
        return /\(2 entries\)/.test(out) ? out : undefined;
      });
      check(!/\(this computer\)[^\n]*offline/.test(r), `${c.name} shows itself offline:\n${r}`);
    }
    log("both list two computers");

    const [sa, sb] = [await openSession(a), await openSession(b)];
    sessions.push(sa, sb);
    const remote = await waitFor("a to see b's session", async () => {
      const names = (await sa.call("list_sessions")).split("\n").map((l) => l.split(/\s{2,}/)[0]);
      return names.find((n) => n?.endsWith(`:${sb.me}`));
    });
    const text = `hello from ${a.name} ${randomBytes(4).toString("hex")}`;
    await sa.call("send", { to: remote, text });
    const got = await waitFor("the message to reach b", async () => {
      const inbox = await sb.call("inbox");
      return inbox.includes(text) ? inbox : undefined;
    });
    check(got.includes(text), "message missing");
    log(`message from ${sa.me} arrived at ${sb.me}`);

    // A session that starts and sends at once: its computer's list has to reach b first.
    const fresh = join(a.home, "fresh");
    mkdirSync(fresh, { recursive: true });
    const sc = await openSession(a, { cwd: fresh, ownHost: true });
    const idOf = async (x) => /Session id: (\S+)/.exec(await x.call("whoami"))?.[1];
    check((await idOf(sc)) !== (await idOf(sa)), "a's new session reused the first");
    sessions.push(sc);
    const first = `first words from ${a.name} ${randomBytes(4).toString("hex")}`;
    const sentFirst = await sc.call("send", { to: remote, text: first });
    const firstId = /message id (\w+)/.exec(sentFirst)?.[1];
    check(firstId, `no message id in: ${sentFirst}`);
    await waitFor("the first message of a new session to reach b", async () => {
      const inbox = await sb.call("inbox");
      return inbox.includes(first) ? inbox : undefined;
    });
    await waitFor("a to see the first message delivered", async () => {
      const st = await sc.call("message_status", { ids: [firstId] });
      return st.includes("Delivered") ? st : undefined;
    });
    check(!(await sc.call("inbox", { unread_only: false })).includes("not delivered"), "bounced");
    log(`first message from ${sc.me} arrived at ${sb.me}`);
  } finally {
    for (const s of sessions) await s.close();
    for (const c of computers) await run(c.bin, ["daemon", "stop"], { cwd: c.home, env: c.env });
    await stopProc(relay?.child);
    await account.close();
  }
}

const work = mkdtempSync(join(tmpdir(), "cvf-"));
let failed = false;
try {
  await main(work);
  log("passed");
} catch (err) {
  failed = true;
  console.error(`flow: FAILED\n${err instanceof FlowError ? err.message : (err?.stack ?? err)}`);
} finally {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (err) {
    console.error(`flow: could not remove ${work}: ${err.message}`);
  }
}
process.exit(failed ? 1 : 0);
