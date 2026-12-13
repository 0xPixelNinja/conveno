// What the onboarding does to the outside world, as one injectable object. The real one reuses
// the same code `conveno setup`, `uninstall` and `login` run; tests pass fakes.
import { basename } from "node:path";
import {
  AccountError,
  type AccountIo,
  CLIS,
  type ConvenoClient,
  completeLogin,
  dataPaths,
  defaultProcessIo,
  fetchAccountStatus,
  localDeviceDetails,
  loginAccountApi,
  type ProcessIo,
  pollDeviceCode,
  readAccountTokens,
  readProcessList,
  readSettings,
  requestDeviceCode,
  SPAWN_TABLE,
  signedInAccountApi,
  versionLabel,
  writeSettings,
} from "@conveno/core";
import type { CliKind } from "@conveno/protocol";
import { openInBrowser, showCode } from "../../account.js";
import { warmAcpAdapters } from "../../acp-warm.js";
import { StoppedError } from "../../apply.js";
import { adapterEnv, type Ctx, connectOpts } from "../../ctx.js";
import { partState } from "../../doctor.js";
import { plainError, tilde } from "../../fmt.js";
import { readWorkerAccess, saveWorkerAccess, type WorkerAccess } from "../../helper-access.js";
import { detectAll } from "../../init.js";
import {
  findAfterInstall,
  type InstallCli,
  installPlan,
  realInstallDeps,
  runInstall,
  runSteps,
  updatePlan,
} from "../../installers.js";
import { chosenTools, saveChoice } from "../../tools.js";
import { noticeShownBySetup, reportSetupDone, type SetupResult } from "../../usage.js";
import { type LinkRun, type LinkView, startLink } from "../pair.js";
import { applyFix, fixIdWith, planFix } from "../setup-data.js";
import { TOOL_ORDER, toolName } from "./copy.js";

/** An optional setup a tool offers that is still off. `question` is the adapter's own text. */
interface ToolOption {
  id: string;
  question: string;
  /** Pre-selected to yes. */
  defaultYes?: boolean;
}

export interface ToolInfo {
  cli: CliKind;
  /** "Claude Code", "Codex", ... */
  name: string;
  installed: boolean;
  version?: string;
  /** Conveno's setup is already in place. */
  connected: boolean;
  /** An update is available. `major`: it replaces the version the person has. */
  update?: { major: boolean };
  /** Conveno can install it for them. */
  installable: boolean;
  /** When not installable: what the person should do instead. */
  installHint?: string;
  options: ToolOption[];
}

/** Hands a step's output lines to the Details view while it runs. */
export interface StepIo {
  line(text: string): void;
  /** Aborted when the person stops the setup or skips this tool. Steps stop between files. */
  signal?: AbortSignal;
}

export type StepResult =
  | {
      ok: true;
      note?: string;
      details?: string[];
      /** Setup approved Conveno inside the tool, so its first-run note is not needed. */
      approved?: boolean;
      /** Setup changed the tool's settings. False: it was already connected, nothing to reload. */
      changed?: boolean;
    }
  | { ok: false; reason: string; details?: string[] };

export type SignInResult = { ok: true } | { ok: false; reason: string };

/** Where this computer stands once it is signed in. */
export type Membership =
  /** It made the list: there is nothing to link. */
  | { kind: "first" }
  /** It is not in the list yet and has to ask. */
  | { kind: "new"; name: string }
  /** The plan links no more computers than are linked. */
  | { kind: "limit" }
  /** The login ended (a reset, a sign-out elsewhere): sign in again first. */
  | { kind: "signed_out" }
  /** The daemon did not say in time, or this computer is in a state Other computers explains. */
  | { kind: "unknown" };

/** Everything the onboarding does to the outside world. */
export interface OnboardingDeps {
  /** What is on this computer, in display order. Never rejects. */
  detect(): Promise<ToolInfo[]>;
  install(cli: CliKind, io: StepIo): Promise<StepResult>;
  update(cli: CliKind, io: StepIo): Promise<StepResult>;
  /** Plan and apply the setup, with the optional ids the person said yes to. */
  connect(cli: CliKind, accept: string[], io: StepIo): Promise<StepResult>;
  /** Take Conveno out of one tool. */
  disconnect(cli: CliKind, io: StepIo): Promise<StepResult>;
  /** The tools saved from an earlier setup. Empty on the first one. */
  chosen(): Promise<CliKind[]>;
  /**
   * Save the choice once the setup worked: the tools that were set up.
   */
  saveChoice(tools: CliKind[]): Promise<void>;
  /** What helpers may do, as saved (the default when never chosen). */
  workerAccess(): Promise<WorkerAccess>;
  /** Save what helpers may do. */
  saveWorkerAccess(access: WorkerAccess): Promise<void>;
  signedIn(): Promise<boolean>;
  /** Browser sign-in. `onCode` gets the page and the code to check. Aborting cancels. */
  signIn(opts: {
    signal: AbortSignal;
    onCode(info: { url: string; page?: string; code: string }): void;
  }): Promise<SignInResult>;
  /**
   * After sign-in: wait for the background service to connect and say whether this computer is
   * the first one or has to link. Never rejects; `unknown` when it cannot tell.
   */
  membership(signal: AbortSignal): Promise<Membership>;
  /** The new computer starts asking its linked computers. Rejects with a plain reason. */
  startLink(onView: (v: LinkView) => void): Promise<void>;
  /** Yes or No on the number. No, and cancel, stop the link at any step. */
  answerLink(accept: boolean): Promise<void>;
  /** Stop following the link. */
  stopLink(): void;
  /** The names of the other linked computers. Empty when it cannot say. */
  linkedPeers(): Promise<string[]>;
  /** Which of these tools are running right now. */
  running(clis: CliKind[]): Promise<CliKind[]>;
  /**
   * Look at all these tools at once (their version probes run in parallel, each with a time cap),
   * so the steps that follow find the answers ready. Never rejects.
   */
  probe(clis: CliKind[], io: { signal?: AbortSignal }): Promise<void>;
  /** Forget what the probes found, so a retry looks again. */
  resetProbes(): void;
  /** The last screen showed the terms line: record that, so usage data may be sent. Never throws. */
  noticeShown(): void;
  /** Setup ended. Anonymous usage data, fire and forget. Never throws. */
  setupDone(result: SetupResult, clis: CliKind[], startedMs: number): void;
  /**
   * Get the helpers' adapters ready (see `acp-warm.ts`). `io.start` is called only when there is
   * something to download, which is when the row shows. Never rejects; resolves with whether
   * everything is ready. Failure or no network is not an error for setup.
   */
  prepareWorkers(clis: CliKind[], io: WorkersIo): Promise<boolean>;
}

/** What `prepareWorkers` reports while it runs. */
interface WorkersIo {
  start(): void;
  line(text: string): void;
}

/* ---------- reading ---------- */

const KNOWN = new Set<string>(TOOL_ORDER);

/** True when no adapter reports Conveno's setup in place: `conveno` then opens the onboarding. */
export async function needsOnboarding(ctx: Ctx): Promise<boolean> {
  // Set up means Conveno's entry is in any tool's settings, current or from an older Conveno
  // (an upgrade changes the entries, which must not bring the onboarding back), and whether or
  // not that tool's program is on PATH right now.
  const env = adapterEnv(ctx);
  for (const adapter of ctx.adapters) {
    try {
      if (partState(await adapter.plan(env), "mcp") !== "missing") return false;
    } catch {
      // Unreadable settings: says nothing either way.
    }
  }
  return true;
}

/** "Grok Build (beta)" for a version that is in beta, as doctor and Your tools say it. */
function betaName(cli: CliKind, name: string, version: string | undefined): string {
  return version !== undefined && versionLabel(cli, version) !== version ? `${name} (beta)` : name;
}

async function detectTools(ctx: Ctx): Promise<ToolInfo[]> {
  const env = adapterEnv(ctx);
  const tools = await Promise.all(
    (await detectAll(ctx)).map(async ({ adapter, detection }): Promise<ToolInfo> => {
      const cli = adapter.cli;
      const known = KNOWN.has(cli);
      const route = known
        ? installPlan(cli as InstallCli, ctx.platform)
        : ({ installable: false, hint: "" } as const);
      const up = known
        ? updatePlan(cli as InstallCli, detection.version)
        : ({ available: false } as const);
      const options: ToolOption[] = [];
      for (const o of adapter.optional ?? []) {
        if (o.available && !(await o.available(env).catch(() => false))) continue;
        if (await o.enabled(env).catch(() => true)) continue;
        options.push({
          id: o.id,
          question: o.question,
          ...(o.defaultYes ? { defaultYes: true } : {}),
        });
      }
      // Connected whether or not the program is on PATH now, so it can still be removed.
      const connected = await adapter
        .plan(env, {})
        .then((p) => p.length === 0)
        .catch(() => false);
      const major = Number.parseInt((detection.version ?? "").replace(/^v/i, ""), 10) < 2;
      return {
        cli,
        name: betaName(cli, toolName(cli, adapter.displayName), detection.version),
        installed: detection.installed,
        ...(detection.version ? { version: detection.version } : {}),
        connected,
        ...(detection.installed && up.available ? { update: { major } } : {}),
        installable: route.installable,
        ...(!route.installable && route.hint ? { installHint: route.hint } : {}),
        options,
      };
    }),
  );
  const rank = (c: CliKind): number => {
    const i = TOOL_ORDER.indexOf(c);
    return i < 0 ? TOOL_ORDER.length : i;
  };
  return tools.sort((a, b) => rank(a.cli) - rank(b.cli));
}

/* ---------- probes ---------- */

/** The longest one `--version` probe may take. A tool that does not answer by then is not there. */
const PROBE_CAP_MS = 8_000;

type ExecResult = { code: number; stdout: string };

function capped(p: Promise<ExecResult>, ms: number): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The tool did not answer in time.")), ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new StoppedError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new StoppedError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * `ctx` with `--version` probes shared and capped: each program is asked once per setup, however
 * many times the adapters ask, and a program that hangs costs one cap, not one per question.
 * Any other command runs as before.
 */
function probing(ctx: Ctx) {
  const cache = new Map<string, Promise<ExecResult>>();
  const exec =
    (signal?: AbortSignal): Ctx["exec"] =>
    (cmd, args) => {
      if (args.length !== 1 || args[0] !== "--version") {
        return signal?.aborted ? Promise.reject(new StoppedError()) : ctx.exec(cmd, args);
      }
      let hit = cache.get(cmd);
      if (!hit) {
        hit = capped(ctx.exec(cmd, args), PROBE_CAP_MS);
        hit.catch(() => undefined);
        cache.set(cmd, hit);
      }
      return abortable(hit, signal);
    };
  return {
    scoped: (signal?: AbortSignal): Ctx => ({ ...ctx, exec: exec(signal) }),
    reset: () => cache.clear(),
  };
}

/* ---------- changing ---------- */

const installIo = (ctx: Ctx, signal?: AbortSignal) => {
  const base = realInstallDeps();
  return {
    ...base,
    platform: ctx.platform,
    env: ctx.env,
    home: ctx.home,
    // Stopping ends the installer too, so nothing keeps going after the app is gone.
    spawn: ((plan, env) => {
      const proc = base.spawn(plan, env);
      if (signal?.aborted) proc.kill();
      else signal?.addEventListener("abort", () => proc.kill(), { once: true });
      return proc;
    }) as typeof base.spawn,
  };
};

async function installTool(ctx: Ctx, cli: CliKind, io: StepIo): Promise<StepResult> {
  const name = toolName(cli);
  const plan = installPlan(cli as InstallCli, ctx.platform);
  if (!plan.installable) return { ok: false, reason: plan.hint };
  for (const s of plan.steps) io.line(`$ ${s.display}`);
  const deps = installIo(ctx, io.signal);
  const r = await runInstall(cli as InstallCli, deps, (l) => io.line(l));
  if (!r.ok) return { ok: false, reason: `Couldn't install ${name}. ${r.reason}` };
  const where = await findAfterInstall(cli as InstallCli, deps);
  if (!where) {
    return {
      ok: false,
      reason: `${name} is installed. Close this window, open a new one, type conveno, and choose Your tools, then Set up again.`,
    };
  }
  io.line(`Found it at ${tilde(where, ctx.home)}`);
  return { ok: true };
}

async function updateTool(ctx: Ctx, cli: CliKind, io: StepIo): Promise<StepResult> {
  const name = toolName(cli);
  const found = (
    await detectAll(
      ctx,
      ctx.adapters.filter((a) => a.cli === cli),
    )
  )[0];
  const plan = updatePlan(cli as InstallCli, found?.detection.version);
  if (!plan.available) return { ok: true };
  for (const s of plan.steps) io.line(`$ ${s.display}`);
  const r = await runSteps(plan.steps, installIo(ctx, io.signal), (l) => io.line(l));
  return r.ok ? { ok: true } : { ok: false, reason: `Couldn't update ${name}. ${r.reason}` };
}

async function changeTool(
  ctx: Ctx,
  cli: CliKind,
  fixId: string,
  failed: string,
  io: StepIo,
): Promise<StepResult> {
  const name = toolName(cli);
  const plan = await planFix(ctx, fixId).catch(() => undefined);
  const files = (plan?.files ?? []).map(
    (f) => `${f.deleted ? "removes" : f.isNew ? "creates" : "changes"} ${f.path}: ${f.summary}`,
  );
  for (const f of files) io.line(f);
  if (files.length > 0) {
    io.line(
      `Backups go to ${tilde(dataPaths(ctx.platform, ctx.dataDir).backups, ctx.home)}/<timestamp>/`,
    );
  }
  try {
    const done = await applyFix(ctx, fixId, io.signal ? { signal: io.signal } : {});
    for (const p of done.problems) io.line(p);
    return {
      ok: true,
      changed: files.length > 0,
      ...(files.length === 0 ? { note: "already connected" } : {}),
      ...(done.approved === undefined ? {} : { approved: done.approved }),
    };
  } catch (e) {
    if (e instanceof StoppedError) return { ok: false, reason: "Stopped." };
    const msg = plainError(e);
    io.line(msg);
    return {
      ok: false,
      reason: `Couldn't ${failed} ${name}. ${msg} Close ${name} and try again.`,
    };
  }
}

/* ---------- sign in, running tools ---------- */

const tokenFile = (ctx: Ctx): string => dataPaths(ctx.platform, ctx.dataDir).account;

const accountIo = (ctx: Ctx): AccountIo => ({
  apiBase: loginAccountApi(ctx.env),
  now: () => ctx.now().getTime(),
});

/** The name of a CLI's window process: its first binary (`agy` for Antigravity). */
const processName = (cli: CliKind): string => CLIS[cli].binaries[0] ?? cli;

/** Words in a command line that mark a background server, helper or protocol process, not a window. */
const SERVER_ARGS =
  /(?:^|\s)(?:app-server|serve|daemon|mcp|acp|--managed-daemon|--service)(?=\s|$)/i;

/**
 * The program name and the rest of a command line: `"C:\Program Files\x\codex.exe" app-server`
 * gives { name: "codex", args: "app-server" }. Lowercase, without folders or `.exe`.
 */
function splitCommand(command: string): { name: string; args: string } | undefined {
  const line = command.trim();
  let exe: string;
  let rest: string;
  const quoted = /^"([^"]*)"\s*(.*)$/.exec(line);
  if (quoted) {
    exe = quoted[1] ?? "";
    rest = quoted[2] ?? "";
  } else {
    // An unquoted path may hold spaces: take it up to `.exe` when there is one.
    const m = /^(.*?\.exe)(?:\s+(.*))?$/i.exec(line) ?? /^(\S+)(?:\s+(.*))?$/.exec(line);
    exe = m?.[1] ?? "";
    rest = m?.[2] ?? "";
  }
  const name = basename(exe.replaceAll("\\", "/"))
    .replace(/\.exe$/i, "")
    .toLowerCase();
  return name === "" ? undefined : { name, args: rest };
}

/**
 * Which of `clis` have a window-like process running: a process of that name whose command line
 * is not a server, daemon, helper or protocol process (`codex app-server --managed-daemon`,
 * `opencode serve --service`). Those outlive every window, so they say nothing about whether the
 * tool is open.
 */
function openTools(processes: { pid?: number; command?: string }[], clis: CliKind[]) {
  const open = new Map<string, number[]>();
  for (const p of processes) {
    if (p.command === undefined) continue;
    const parts = splitCommand(p.command);
    if (parts && !SERVER_ARGS.test(parts.args)) {
      open.set(parts.name, [...(open.get(parts.name) ?? []), p.pid ?? 0]);
    }
  }
  return clis
    .filter((c) => open.has(processName(c)))
    .map((cli) => ({
      cli,
      pids: open.get(processName(cli)) ?? [],
    }));
}

/** True when the process runs with this HOME. Only Linux says so (`/proc/<pid>/environ`). */
async function usesHome(io: ProcessIo, pid: number, home: string | undefined): Promise<boolean> {
  if (io.platform !== "linux" || !home || pid <= 0) return true;
  try {
    const env = await io.readFile(`/proc/${pid}/environ`);
    return env.split("\0").includes(`HOME=${home}`);
  } catch {
    // Not readable: it is another user's process.
    return false;
  }
}

/** Which of `clis` are open and use this computer's HOME (a copy of the tool elsewhere is no matter). */
async function runningTools(ctx: Ctx, clis: CliKind[]): Promise<CliKind[]> {
  try {
    const io = ctx.processIo ?? { ...defaultProcessIo, platform: ctx.platform };
    const list = await readProcessList(io);
    if (!list) return [];
    const out: CliKind[] = [];
    for (const { cli, pids } of openTools(list, clis)) {
      for (const pid of pids) {
        if (await usesHome(io, pid, ctx.env.HOME ?? ctx.env.USERPROFILE)) {
          out.push(cli);
          break;
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Default setup must just work: Claude Code and Codex helpers need an adapter, so unless the person
 * already answered (Helper downloads, or `--no-acp-adapters`), setup allows fetching it with npx.
 */
export function allowAdapterDownloads(ctx: Ctx, clis: readonly CliKind[]): void {
  try {
    if (!clis.some((c) => SPAWN_TABLE[c]?.acp?.adapterPackage)) return;
    const path = dataPaths(ctx.platform, ctx.dataDir).settings;
    if (readSettings(path).acpAdapterNpx === undefined)
      writeSettings(path, { acpAdapterNpx: true });
  } catch {
    // Not saving is fine: the helpers step in Conveno's menu turns it on later.
  }
}

const MEMBERSHIP_WAIT_MS = 20_000;
const MEMBERSHIP_POLL_MS = 500;

const SIGN_IN_FAILED = "Couldn't sign you in. You can try again any time from Other computers.";

/** The real side effects for `ctx`. */
export function createOnboardingDeps(ctx: Ctx): OnboardingDeps {
  const probes = probing(ctx);
  let client: Promise<ConvenoClient> | undefined;
  let link: LinkRun | undefined;
  const daemon = (): Promise<ConvenoClient> => {
    client ??= ctx.connect(connectOpts(ctx, true)).catch((e: unknown) => {
      client = undefined;
      throw e;
    });
    return client;
  };
  // Installing or updating changes what a probe finds.
  const afterChange = async (r: Promise<StepResult>): Promise<StepResult> => {
    const done = await r;
    if (done.ok) probes.reset();
    return done;
  };
  return {
    detect: () => detectTools(probes.scoped()).catch(() => []),
    install: (cli, io) => afterChange(installTool(probes.scoped(io.signal), cli, io)),
    update: (cli, io) => afterChange(updateTool(probes.scoped(io.signal), cli, io)),
    connect: (cli, accept, io) =>
      changeTool(probes.scoped(io.signal), cli, fixIdWith(cli, accept), "connect", io),
    disconnect: (cli, io) =>
      changeTool(probes.scoped(io.signal), cli, `uninstall:${cli}`, "remove Conveno from", io),
    probe: async (clis, io) => {
      const exec = probes.scoped(io.signal).exec;
      await Promise.allSettled(clis.map((c) => exec(processName(c), ["--version"])));
    },
    resetProbes: () => probes.reset(),
    noticeShown: () => noticeShownBySetup(ctx),
    setupDone: (result, clis, startedMs) => reportSetupDone(ctx, result, clis, startedMs),
    chosen: () => chosenTools(ctx),
    saveChoice: async (tools) => {
      saveChoice(ctx, tools);
    },
    workerAccess: async () => readWorkerAccess(ctx).access,
    saveWorkerAccess: async (access) => {
      saveWorkerAccess(ctx, { access });
    },
    signedIn: async () => {
      const file = tokenFile(ctx);
      const tokens = await readAccountTokens(file).catch(() => null);
      if (!tokens) return false;
      try {
        await fetchAccountStatus(tokens.refreshToken, {
          apiBase: signedInAccountApi(file, ctx.env),
          now: () => ctx.now().getTime(),
        });
      } catch (e) {
        return !(e instanceof AccountError && e.code === "session_expired");
      }
      return true;
    },
    signIn: async ({ signal, onCode }) => {
      // The computer reports itself with the login, so the web app lists it at once.
      const io = { ...accountIo(ctx), device: localDeviceDetails() };
      try {
        const code = await requestDeviceCode(io);
        onCode({
          url: code.verificationUriComplete,
          page: code.verificationUri,
          code: showCode(code.userCode),
        });
        openInBrowser(ctx.platform, code.verificationUriComplete);
        const session = await pollDeviceCode(code, { ...io, signal });
        if (signal.aborted) return { ok: false, reason: "Sign-in was cancelled." };
        await completeLogin(tokenFile(ctx), session, io);
        await daemon()
          .then((c) => c["relay.recheck"]({}))
          .catch(() => undefined);
        return { ok: true };
      } catch (e) {
        if (e instanceof AccountError && e.code === "network") {
          return {
            ok: false,
            reason: "Can't reach Conveno. Try again later.",
          };
        }
        return { ok: false, reason: SIGN_IN_FAILED };
      }
    },
    membership: async (signal) => {
      // The service connects to the relay a moment after the login; poll until it says.
      const until = Date.now() + MEMBERSHIP_WAIT_MS;
      while (!signal.aborted && Date.now() < until) {
        try {
          const c = await daemon();
          const r = await c["relay.status"]({});
          if (r.state === "logged_out") return { kind: "signed_out" };
          // A computer that was in the list before a reset: the relay holds none now.
          if (r.conflict && !r.conflict.relay) {
            await c["devices.reset"]({});
            await new Promise((resolve) => setTimeout(resolve, MEMBERSHIP_POLL_MS));
            continue;
          }
          if (r.state === "unpaired") return { kind: "new", name: r.device.name };
          if (r.state === "connected" && r.list) {
            return r.peers.length === 0 ? { kind: "first" } : { kind: "unknown" };
          }
          if (r.state === "device_limit") return { kind: "limit" };
          if (["revoked", "upgrade_required"].includes(r.state)) {
            return { kind: "unknown" };
          }
        } catch {
          // Not up yet: try again.
        }
        await new Promise((resolve) => setTimeout(resolve, MEMBERSHIP_POLL_MS));
      }
      return { kind: "unknown" };
    },
    startLink: async (onView) => {
      link?.stop();
      link = await startLink(await daemon(), { onView });
    },
    answerLink: async (accept) => {
      if (link) await link.answer(accept);
    },
    stopLink: () => {
      link?.stop();
      link = undefined;
    },
    linkedPeers: async () => {
      try {
        const r = await (await daemon())["devices.list"]({});
        return r.devices.filter((d) => !d.self).map((d) => d.name);
      } catch {
        return [];
      }
    },
    running: async (clis) => {
      return runningTools(ctx, clis);
    },
    prepareWorkers: async (clis, io) => {
      allowAdapterDownloads(ctx, clis);
      const r = await warmAcpAdapters(ctx, clis, {
        onStart: io.start,
        onLine: io.line,
      }).catch(() => undefined);
      return r?.status === "ready";
    },
  };
}
