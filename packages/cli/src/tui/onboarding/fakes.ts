// Fake side effects for the onboarding's tests and its preview script. Nothing here touches the
// machine. Every call is recorded in `calls`.
import type { CliKind } from "@conveno/protocol";
import type { WorkerAccess } from "../../worker-access.js";
import { toolName } from "./copy.js";
import type { OnboardingDeps, SignInResult, StepIo, StepResult, ToolInfo } from "./deps.js";

/** A tool as `detect` reports it: installed and not connected, unless `over` says otherwise. */
export function tool(cli: CliKind, over: Partial<ToolInfo> = {}): ToolInfo {
  const installed = over.installed ?? true;
  return {
    cli,
    name: toolName(cli),
    installed,
    connected: false,
    installable: true,
    options: [],
    ...over,
  };
}

export interface FakeOptions {
  tools?: ToolInfo[];
  /** The tools saved from an earlier setup. Default none: the first setup. */
  chosen?: CliKind[];
  signedIn?: boolean;
  /** What workers may do, as saved. Default edit. */
  workerAccess?: WorkerAccess;
  running?: CliKind[];
  /** Adapters to get ready, as `prepareWorkers` finds them. Default none: no row. */
  workers?: { ready: boolean; lines?: string[] };
  /** Results by `install:<cli>`, `update:<cli>`, `connect:<cli>`, `disconnect:<cli>`. Default ok. */
  results?: Record<string, StepResult | (() => StepResult | Promise<StepResult>)>;
  /** Lines each step reports while it runs. */
  lines?: Record<string, string[]>;
  signIn?: (opts: {
    signal: AbortSignal;
    onCode(info: { url: string; code: string }): void;
  }) => Promise<SignInResult>;
}

export interface FakeDeps extends OnboardingDeps {
  /** `install:codex`, `connect:claude:some-option`, `saveChoice:claude,codex:claude`, ... in call order. */
  calls: string[];
  /** What was saved for worker access, in order. */
  access: WorkerAccess[];
}

export function fakeDeps(opts: FakeOptions = {}): FakeDeps {
  const calls: string[] = [];
  const access: WorkerAccess[] = [];
  const run = async (key: string, io: StepIo): Promise<StepResult> => {
    for (const l of opts.lines?.[key] ?? []) io.line(l);
    const r = opts.results?.[key];
    if (typeof r === "function") return r();
    return r ?? { ok: true };
  };
  return {
    calls,
    access,
    detect: async () => opts.tools ?? [tool("claude")],
    install: async (cli, io) => {
      calls.push(`install:${cli}`);
      return run(`install:${cli}`, io);
    },
    update: async (cli, io) => {
      calls.push(`update:${cli}`);
      return run(`update:${cli}`, io);
    },
    connect: async (cli, accept, io) => {
      calls.push(accept.length > 0 ? `connect:${cli}:${accept.join(",")}` : `connect:${cli}`);
      return run(`connect:${cli}`, io);
    },
    disconnect: async (cli, io) => {
      calls.push(`disconnect:${cli}`);
      return run(`disconnect:${cli}`, io);
    },
    chosen: async () => opts.chosen ?? [],
    saveChoice: async (tools, lead) => {
      calls.push(`saveChoice:${tools.join(",")}${lead ? `:${lead}` : ""}`);
    },
    workerAccess: async () => opts.workerAccess ?? "edit",
    saveWorkerAccess: async (a) => {
      access.push(a);
    },
    signedIn: async () => opts.signedIn ?? false,
    signIn: async (o) => {
      calls.push("signIn");
      return opts.signIn ? opts.signIn(o) : { ok: true };
    },
    running: async (clis) => clis.filter((c) => opts.running?.includes(c)),
    prepareWorkers: async (clis, io) => {
      if (!opts.workers) return true;
      calls.push(`workers:${clis.join(",")}`);
      io.start();
      for (const l of opts.workers.lines ?? []) io.line(l);
      return opts.workers.ready;
    },
  };
}
