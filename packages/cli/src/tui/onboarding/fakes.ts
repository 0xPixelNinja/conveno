// Fake side effects for the onboarding's tests and its preview script. Nothing here touches the
// machine. Every call is recorded in `calls`.
import type { CliKind, DeviceId, LinkStatus } from "@conveno/protocol";
import type { WorkerAccess } from "../../helper-access.js";
import type { LinkView } from "../pair.js";
import { toolName } from "./copy.js";
import type {
  Membership,
  OnboardingDeps,
  SignInResult,
  StepIo,
  StepResult,
  ToolInfo,
} from "./deps.js";
import { type Action, initialState, reduce, type State } from "./state.js";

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
  /** Replaces `detect`, to hold the tools back (the "Checking your tools…" case). */
  detect?: () => Promise<ToolInfo[]>;
  /** The tools saved from an earlier setup. Default none: the first setup. */
  chosen?: CliKind[];
  signedIn?: boolean;
  /** What helpers may do, as saved. Default edit. */
  workerAccess?: WorkerAccess;
  running?: CliKind[];
  /** Adapters to get ready, as `prepareWorkers` finds them. Default none: no row. */
  workers?: { ready: boolean; lines?: string[] };
  /** Results by `install:<cli>`, `update:<cli>`, `connect:<cli>`, `disconnect:<cli>`. Default ok. */
  results?: Record<string, StepResult | (() => StepResult | Promise<StepResult>)>;
  /** Runs when the working step looks at all the tools at once. Hold it back to fake a slow tool. */
  probe?: (clis: CliKind[]) => Promise<void>;
  /** Lines each step reports while it runs. */
  lines?: Record<string, string[]>;
  signIn?: (opts: {
    signal: AbortSignal;
    onCode(info: { url: string; code: string }): void;
  }) => Promise<SignInResult>;
  /** What the background service says after sign-in. Default: the first computer. */
  membership?: Membership;
  /** Replaces `membership`, to hold it back (the "Checking" case). */
  membershipWait?: () => Promise<Membership>;
  /** Why the link does not start. */
  linkError?: Error;
  /** The other computers' names once linked. */
  peers?: string[];
}

export interface FakeDeps extends OnboardingDeps {
  /** `install:codex`, `connect:claude:some-option`, `saveChoice:claude,codex:claude`, ... in call order. */
  calls: string[];
  /** What was saved for helper access, in order. */
  access: WorkerAccess[];
  /** `notice`, `done:<result>:<clis>` as the setup reported them. */
  usage: string[];
  /** How many times the probes were reset (a retry looks again). */
  resets: { count: number };
  /** The link as the daemon would report it: `push` sends the screen a new view. */
  link: { push(v: LinkView): void };
}

export function fakeDeps(opts: FakeOptions = {}): FakeDeps {
  const calls: string[] = [];
  const access: WorkerAccess[] = [];
  const resets = { count: 0 };
  const usage: string[] = [];
  let onView: ((v: LinkView) => void) | undefined;
  const run = async (key: string, io: StepIo): Promise<StepResult> => {
    for (const l of opts.lines?.[key] ?? []) io.line(l);
    const r = opts.results?.[key];
    if (typeof r === "function") return r();
    return r ?? { ok: true };
  };
  return {
    calls,
    access,
    resets,
    usage,
    link: { push: (v) => onView?.(v) },
    detect: async () => (opts.detect ? opts.detect() : (opts.tools ?? [tool("claude")])),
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
    saveChoice: async (tools) => {
      calls.push(`saveChoice:${tools.join(",")}`);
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
    membership: async () => {
      calls.push("membership");
      return opts.membershipWait ? opts.membershipWait() : (opts.membership ?? { kind: "first" });
    },
    startLink: async (cb) => {
      calls.push("startLink");
      if (opts.linkError) throw opts.linkError;
      onView = cb;
    },
    answerLink: async (accept) => {
      calls.push(`answerLink:${accept}`);
    },
    stopLink: () => {
      calls.push("stopLink");
    },
    linkedPeers: async () => opts.peers ?? [],
    running: async (clis) => clis.filter((c) => opts.running?.includes(c)),
    probe: async (clis) => {
      if (opts.probe) calls.push(`probe:${clis.join(",")}`);
      await opts.probe?.(clis);
    },
    resetProbes: () => {
      resets.count++;
    },
    noticeShown: () => {
      usage.push("notice");
    },
    setupDone: (result, clis) => {
      usage.push(`done:${result}:${clis.join(",")}`);
    },
    prepareWorkers: async (clis, io) => {
      if (!opts.workers) return true;
      calls.push(`helpers:${clis.join(",")}`);
      io.start();
      for (const l of opts.workers.lines ?? []) io.line(l);
      return opts.workers.ready;
    },
  };
}

/** One screen of the onboarding, as the preview script and the render tests draw it. */
export interface Scene {
  /** File-name friendly: `1-welcome`, `5-working-failed`. */
  id: string;
  title: string;
  state: State;
  /** Draw with motion on, at this tick. */
  at?: number;
}

const peer = { deviceId: "01KB0000000000000000000002" as DeviceId, name: "Office laptop" };

const linkView = (status: Omit<LinkStatus, "linkId">, sawNumber = false): LinkView => ({
  status: { linkId: "l1", ...status },
  sawNumber,
});

const play = (s: State, ...actions: Action[]): State => actions.reduce(reduce, s);

/** Every step, with fake tools, in order. */
export function scenes(): Scene[] {
  const tools = [
    tool("claude"),
    tool("codex", { update: { major: false } }),
    tool("antigravity", {
      options: [
        {
          id: "antigravity-allow-relay",
          question:
            "Allow Conveno's helper in Antigravity now, so it doesn't ask you the first time?",
          defaultYes: true,
        },
      ],
    }),
    tool("opencode", { installed: false }),
    tool("grok", { installed: false }),
  ];
  const loaded = (start: "welcome" | "tools", list = tools): State =>
    play(initialState(start), { type: "loaded", tools: list, signedIn: false, chosen: [] });

  const out: Scene[] = [];
  const add = (id: string, title: string, state: State, at?: number): void => {
    out.push({ id, title, state, ...(at !== undefined ? { at } : {}) });
  };

  add("1-welcome", "1. Welcome", loaded("welcome"));
  const pickList = play(loaded("welcome"), { type: "begin" });
  add("2-tools", "2. Your tools", pickList);

  const picked = play(pickList, { type: "pick", ids: ["claude", "codex", "opencode"] });
  const asked = play(picked, { type: "submitTools" });
  add("4-question-install", "4. A question (install)", asked);
  add(
    "4-question-option",
    "4. A question (optional setup)",
    play(loaded("welcome"), { type: "pick", ids: ["antigravity"] }, { type: "submitTools" }),
  );
  const noInstaller = [
    tool("claude"),
    tool("grok", {
      installed: false,
      installable: false,
      installHint:
        "Install Grok Build from its website, then open Conveno again and choose Your tools, then Set up again.",
    }),
  ];
  add(
    "4-question-missing",
    "4. A tool that cannot be installed",
    play(
      loaded("tools", noInstaller),
      { type: "pick", ids: ["claude", "grok"] },
      { type: "submitTools" },
    ),
  );
  add(
    "2-tools-checking",
    "2. Your tools (still checking)",
    play(initialState("tools"), { type: "pick", ids: ["claude"] }, { type: "submitTools" }),
    3,
  );
  add(
    "2-tools-empty",
    "2. Your tools (nothing picked)",
    play(loaded("welcome"), { type: "begin" }, { type: "submitTools" }),
  );
  const connectedList = [
    tool("claude", { connected: true }),
    tool("codex", { connected: true }),
    tool("grok", { connected: true }),
  ];
  add(
    "2-remove",
    "Remove a connected tool",
    play(
      loaded("tools", connectedList),
      { type: "pick", ids: ["claude", "grok"] },
      { type: "submitTools" },
    ),
  );

  const access = play(asked, { type: "answer", yes: true }, { type: "answer", yes: true });
  add("4-access", "4. What helpers may do", access);

  const running = play(
    access,
    { type: "chooseAccess", access: access.access },
    { type: "rowStart", cli: "claude" },
    { type: "rowDone", cli: "claude", result: { ok: true } },
    { type: "rowStart", cli: "codex" },
    { type: "rowLine", cli: "codex", line: "changes ~/.codex/config.toml: add the Conveno entry" },
  );
  add("5-working", "5. Setting things up", running, 4);

  const failed = play(
    running,
    {
      type: "rowDone",
      cli: "codex",
      result: { ok: false, reason: "Codex's settings file is locked. Close Codex and try again." },
    },
    { type: "rowStart", cli: "opencode" },
    { type: "rowLine", cli: "opencode", line: "$ npm install -g @opencode/cli" },
    { type: "rowLine", cli: "opencode", line: "added 42 packages in 9s" },
  );
  add(
    "5-working-failed",
    "5. Setting things up (a failure, with details)",
    play(failed, { type: "toggleDetails" }),
    2,
  );

  add(
    "5-working-failed-short",
    "5. Setting things up (a failure, with buttons)",
    play(
      loaded("tools", [tool("claude"), tool("codex")]),
      { type: "pick", ids: ["claude", "codex"] },
      { type: "submitTools" },
      { type: "chooseAccess", access: "edit" },
      { type: "rowStart", cli: "claude" },
      { type: "rowDone", cli: "claude", result: { ok: true } },
      { type: "rowStart", cli: "codex" },
      {
        type: "rowDone",
        cli: "codex",
        result: { ok: false, reason: "Couldn't connect Codex. Close Codex and try again." },
      },
    ),
  );
  const settled = play(
    failed,
    { type: "skip" },
    { type: "rowInstalled", cli: "opencode" },
    { type: "rowDone", cli: "opencode", result: { ok: true } },
  );
  add("5-working-done", "5. Setting things up (all done)", settled);

  const account = play(settled, { type: "continue" });
  add("6-account", "6. Other computers", account);
  add(
    "6-account-waiting",
    "6. Other computers (waiting for the browser)",
    play(
      account,
      { type: "signInStart" },
      {
        type: "signInCode",
        info: {
          url: "https://app.conveno.dev/device?user_code=ABCD1234",
          page: "https://app.conveno.dev/device",
          code: "ABCD-1234",
        },
      },
    ),
    2,
  );
  const signedIn = play(account, { type: "signInDone" });
  add("6-link-checking", "6. Connecting after sign-in", signedIn, 2);
  const asking = play(
    signedIn,
    { type: "membership", kind: { name: "Dev-PC" } },
    { type: "linkView", view: linkView({ state: "waiting", online: 2 }) },
  );
  add("6-link-waiting", "6. Link this computer (N1)", asking, 2);
  add(
    "6-link-waiting-web",
    "6. Link this computer (web approval is set up)",
    play(asking, {
      type: "linkView",
      view: linkView({ state: "waiting", online: 2, web: true, webCode: "123 456" }),
    }),
    2,
  );
  add(
    "6-link-none-online",
    "6. Link this computer (no other computer is on)",
    play(asking, { type: "linkView", view: linkView({ state: "waiting", online: 0 }) }),
    2,
  );
  add(
    "6-link-quiet",
    "6. Link this computer (nobody answered yet)",
    play(asking, { type: "linkQuiet" }),
    2,
  );
  const compare = play(asking, {
    type: "linkView",
    view: linkView({ state: "confirm", sas: "4821 0937", peer }, true),
  });
  add("6-link-compare", "6. Check the number (N2)", compare);
  add(
    "6-link-waiting-peer",
    "6. Waiting for the other computer to say yes",
    play(compare, {
      type: "linkView",
      view: linkView({ state: "waiting_peer", sas: "4821 0937", peer }, true),
    }),
    2,
  );
  const linked = play(
    compare,
    { type: "linkView", view: linkView({ state: "done", peer }, true) },
    { type: "linkPeers", names: ["Office laptop", "Home PC"] },
  );
  add("6-link-done", "6. Linked (N3)", linked);
  add(
    "6-link-done-web",
    "6. Linked from the web",
    play(linked, { type: "linkView", view: linkView({ state: "done", peer, via: "web" }, true) }),
  );
  add(
    "6-link-failed",
    "6. The other computer said no",
    play(compare, {
      type: "linkView",
      view: linkView({ state: "failed", reason: "declined", peer }, true),
    }),
  );
  add(
    "6-link-limit",
    "6. The plan links no more",
    play(asking, {
      type: "linkView",
      view: linkView({ state: "failed", reason: "device_limit" }),
    }),
  );
  add("7-finish-linked", "7. Finish (after linking)", play(linked, { type: "linkLeave" }));
  add(
    "7-finish-first",
    "7. Finish (the first computer)",
    play(signedIn, { type: "membership", kind: "first" }, { type: "running", clis: ["claude"] }),
  );
  add(
    "7-finish-skipped",
    "7. Finish (linking left for later)",
    play(compare, { type: "linkLeave" }),
  );
  add(
    "7-finish",
    "7. Finish",
    play(account, { type: "later" }, { type: "running", clis: ["claude"] }),
  );
  const approvals = play(
    loaded("tools", [tool("claude"), tool("codex"), tool("antigravity")]),
    { type: "pick", ids: ["claude", "codex", "antigravity"] },
    { type: "submitTools" },
    { type: "chooseAccess", access: "edit" },
    ...(["claude", "codex", "antigravity"] as const).flatMap((cli): Action[] => [
      { type: "rowStart", cli },
      { type: "rowDone", cli, result: { ok: true } },
    ]),
    { type: "continue" },
    { type: "later" },
    { type: "running", clis: ["claude", "codex"] },
  );
  add("7-finish-approvals", "7. Finish (first-run notes, tools open)", approvals);
  const nothing = play(
    loaded("tools", [tool("claude"), tool("codex")]),
    { type: "pick", ids: ["claude", "codex"] },
    { type: "submitTools" },
    { type: "chooseAccess", access: "edit" },
    { type: "rowStart", cli: "claude" },
    {
      type: "rowDone",
      cli: "claude",
      result: { ok: false, reason: "Couldn't connect Claude Code." },
    },
    { type: "rowStart", cli: "codex" },
    { type: "rowDone", cli: "codex", result: { ok: false, reason: "Couldn't connect Codex." } },
    { type: "skip" },
    { type: "continue" },
  );
  add("7-finish-nothing", "7. Nothing was set up", nothing);
  return out;
}
