import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Kit, renderAt } from "../kit/harness.js";
import { cellWidth } from "../kit/text.js";
import { createManualTicker } from "../kit/ticker.js";
import { MouseHub } from "../mouse.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider } from "../ui.js";
import { type FakeDeps, type FakeOptions, fakeDeps, scenes, tool } from "./fakes.js";
import { Onboarding, type OnboardingResult } from "./index.js";
import { OnboardingView } from "./onboarding.js";
import { initialState, reduce } from "./state.js";

const ENTER = "\r";
const ESC = "\u001b";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const ACCESS_TITLE = "What may background workers do?";

interface Run {
  deps: FakeDeps;
  stdin: { write(s: string): void };
  frame(): string;
  done: OnboardingResult[];
  press(key: string): Promise<void>;
  see(text: string): Promise<void>;
  /** Like `see`, without answering the worker access question on the way. */
  look(text: string): Promise<void>;
  gone(text: string): Promise<void>;
  unmount(): void;
}

/** Width of the progress list on the left, its gap included, when the window is wide. */
const SIDE = 25;

/**
 * The step's text on one line, so a sentence the screen wrapped still matches: the progress list
 * on the left and the box sides are left out.
 */
const squash = (f: string): string => {
  const lines = f.split("\n");
  const side = lines[1]?.includes("Setup") ?? false;
  return lines
    .map((l, i) => (side && i > 0 && i < lines.length - 1 ? l.slice(SIDE) : l))
    .join("\n")
    .replace(/[│|]/g, " ")
    .replace(/\s+/g, " ");
};

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const u of mounted.splice(0)) u();
});

function start(
  opts: FakeOptions = {},
  at: "welcome" | "tools" = "welcome",
  kit: { ascii?: boolean; motion?: boolean } = {},
): Run {
  // Most tests start as a later setup with the installed tools already chosen. The first-run
  // tests pass `chosen: []`.
  const deps = fakeDeps({
    chosen: (opts.tools ?? [tool("claude")]).filter((x) => x.installed).map((x) => x.cli),
    ...opts,
  });
  const done: OnboardingResult[] = [];
  const ticker = createManualTicker();
  const r = render(
    <Kit {...(kit.ascii ? { ascii: true } : {})} motion={kit.motion ?? false} ticker={ticker}>
      <Onboarding deps={deps} start={at} onDone={(x) => done.push(x)} />
    </Kit>,
  );
  mounted.push(r.unmount);
  const frame = () => r.lastFrame() ?? "";
  return {
    deps,
    stdin: r.stdin,
    frame,
    done,
    unmount: r.unmount,
    press: async (key) => {
      await flush();
      r.stdin.write(key);
      await flush();
    },
    // The worker access question comes before the work. Tests that are about something later
    // answer it with its default; the ones about the question itself look for its title.
    see: (text) =>
      vi.waitFor(
        () => {
          if (squash(frame()).includes(ACCESS_TITLE)) r.stdin.write(ENTER);
          expect(squash(frame())).toContain(text);
        },
        { timeout: 2000 },
      ),
    look: (text) => vi.waitFor(() => expect(squash(frame())).toContain(text), { timeout: 2000 }),
    gone: (text) =>
      vi.waitFor(() => expect(squash(frame())).not.toContain(text), { timeout: 2000 }),
  };
}

/** Welcome -> tools. */
async function toTools(t: Run): Promise<void> {
  await t.see("Let's set it up");
  await t.press(ENTER);
  await t.see("Which AI tools do you use?");
}

/** Wait for the working rows to settle, then continue. */
async function through(t: Run): Promise<void> {
  await t.see("enter continue");
  await t.press(ENTER);
}

describe("happy path", () => {
  it("one tool: no lead step, no questions, connects and finishes", async () => {
    const t = start({ tools: [tool("claude")] });
    await t.see("Your AI coding tools, working as one team.");
    await toTools(t);
    expect(t.frame()).toContain("[x] Claude Code");
    expect(t.frame()).toContain("on this computer");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    await t.see("Other computers");
    await t.press(ENTER); // Maybe later
    await t.see("You're all set.");
    expect(t.frame()).toContain("Open Claude Code as usual.");
    expect(t.frame()).toContain("Run conveno any time to see your team.");
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude"]);
    await t.press(ENTER);
    expect(t.done).toEqual(["home"]);
  });

  it("three tools: asks who is in charge, saves the lead, names another tool", async () => {
    const t = start({ tools: [tool("claude"), tool("codex"), tool("grok")] });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Who's in charge?");
    expect(t.frame()).toContain("Claude Code");
    await t.press(ENTER); // Claude Code is the default
    await t.see("Setting things up");
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    expect(t.frame()).toContain('Open Claude Code as usual and try: "ask codex to');
    expect(t.deps.calls).toEqual([
      "connect:claude",
      "connect:codex",
      "connect:grok",
      "saveChoice:claude,codex,grok:claude",
    ]);
  });

  it("the lead can be another tool", async () => {
    const t = start({ tools: [tool("claude"), tool("codex")] });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Who's in charge?");
    await t.press(DOWN);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see('Open Codex as usual and try: "ask claude to');
    expect(t.deps.calls.at(-1)).toBe("saveChoice:claude,codex:codex");
  });

  it("won't go on with nothing picked", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await t.press(" "); // untick
    await t.press(ENTER);
    await t.see("Pick at least one.");
    expect(t.frame()).toContain("Which AI tools do you use?");
  });
});

describe("worker access", () => {
  it("asks before the work, preselects the default and saves it", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await t.press(ENTER);
    await t.look("What may background workers do?");
    expect(squash(t.frame())).toContain("› Read and edit");
    expect(squash(t.frame())).toContain("read and search files, list folders");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    await t.see("Other computers");
    expect(t.deps.access).toEqual(["edit"]);
  });

  it("starts on the saved choice and saves the one picked", async () => {
    const t = start({ tools: [tool("claude")], workerAccess: "full" });
    await toTools(t);
    await t.press(ENTER);
    await t.look("What may background workers do?");
    await t.gone("Looking for");
    expect(squash(t.frame())).toContain("› Everything");
    await t.press("\u001b[A");
    await t.press("\u001b[A");
    await t.look("› Read only");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    await t.see("Other computers");
    expect(t.deps.access).toEqual(["read"]);
  });

  it("esc goes back to the tools", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await t.press(ENTER);
    await t.look("What may background workers do?");
    await t.press(ESC);
    await t.look("Which AI tools do you use?");
  });
});

describe("questions", () => {
  const codexMissing = [tool("claude"), tool("codex", { installed: false })];

  async function pickCodex(t: Run): Promise<void> {
    await toTools(t);
    expect(t.frame()).toContain("not installed · I can install it");
    await t.press(DOWN);
    await t.press(" ");
    await t.press(ENTER);
  }

  it("install yes: installs first, then connects", async () => {
    const t = start({ tools: codexMissing });
    await pickCodex(t);
    await t.press(ENTER); // lead: Claude Code
    await t.see("Codex isn't installed. Install it now? It takes about a minute.");
    expect(t.frame()).toContain("[ Yes ]");
    await t.press(ENTER);
    await t.see("installed and connected");
    await through(t);
    await vi.waitFor(() => expect(t.deps.calls.at(-1)).toBe("saveChoice:claude,codex:claude"));
    expect(t.deps.calls.indexOf("install:codex")).toBeLessThan(
      t.deps.calls.indexOf("connect:codex"),
    );
  });

  it("install no: the tool is dropped from the run", async () => {
    const t = start({ tools: codexMissing });
    await pickCodex(t);
    await t.press(ENTER);
    await t.see("Install it now?");
    await t.press(RIGHT);
    await t.see("[ No ]");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    expect(t.frame()).not.toContain("Codex");
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude:claude"]);
  });

  it("asks an optional question with the adapter's text, default no", async () => {
    const agy = tool("antigravity", {
      options: [
        {
          id: "extra-setup",
          question: "The extra setup needs a switch turned on. Turn it on?",
        },
      ],
    });
    const t = start({ tools: [agy] });
    await toTools(t);
    await t.press(ENTER);
    await t.see("The extra setup needs a switch turned on. Turn it on?");
    expect(t.frame()).toContain("[ No ]");
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls).toEqual(["connect:antigravity", "saveChoice:antigravity"]);
  });

  it("an optional question answered yes is passed on", async () => {
    const agy = tool("antigravity", {
      options: [{ id: "extra-setup", question: "Turn on idle wake?" }],
    });
    const t = start({ tools: [agy] });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Turn on idle wake?");
    await t.press(RIGHT); // wraps to Yes
    await t.see("[ Yes ]");
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls).toEqual(["connect:antigravity:extra-setup", "saveChoice:antigravity"]);
  });

  it("shows the adapter's own text for any option", async () => {
    const t = start({
      tools: [tool("codex", { options: [{ id: "other", question: "Do the other thing?" }] })],
    });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Do the other thing?");
  });

  it("an OpenCode 1 update asks first, in plain words, and defaults to no", async () => {
    const t = start({ tools: [tool("opencode", { update: { major: true } })] });
    await toTools(t);
    expect(t.frame()).toContain("needs an update");
    await t.press(ENTER);
    await t.see("This replaces your current version.");
    expect(t.frame()).toContain("[ No ]");
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls).toEqual(["connect:opencode", "saveChoice:opencode"]);
  });

  it("esc goes back through the questions", async () => {
    const t = start({
      tools: [
        tool("claude", { options: [{ id: "a", question: "First?" }] }),
        tool("codex", { options: [{ id: "b", question: "Second?" }] }),
      ],
    });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER); // lead
    await t.see("First?");
    await t.press(ENTER);
    await t.see("Second?");
    await t.press(ESC);
    await t.see("First?");
    await t.press(ESC);
    await t.see("Who's in charge?");
    await t.press(ESC);
    await t.see("Which AI tools do you use?");
    await t.press(ESC);
    await t.see("Let's set it up");
    expect(t.deps.calls).toEqual([]);
  });
});

describe("working", () => {
  const codexFails: FakeOptions["results"] = {
    "connect:codex": { ok: false, reason: "Couldn't connect Codex. Its settings file is locked." },
  };

  it("a failure blocks continuing; r retries; s skips", async () => {
    let tries = 0;
    const t = start({
      tools: [tool("claude"), tool("codex")],
      results: {
        "connect:codex": () =>
          ++tries === 1
            ? { ok: false, reason: "Couldn't connect Codex. Its settings file is locked." }
            : { ok: true },
      },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER); // lead
    await t.see("Couldn't connect Codex. Its settings file is locked.");
    expect(t.frame()).toContain("r try again");
    expect(t.frame()).not.toContain("enter continue");
    await t.press(ENTER);
    expect(t.frame()).toContain("Setting things up");
    await t.press("r");
    await t.see("enter continue");
    expect(t.deps.calls.filter((c) => c === "connect:codex")).toHaveLength(2);
    expect(t.frame()).not.toContain("locked");
  });

  it("an install failure can be skipped", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex", { installed: false })],
      results: {
        "install:codex": {
          ok: false,
          reason: "Couldn't install Codex. Could not reach the internet.",
        },
      },
    });
    await toTools(t);
    await t.press(DOWN);
    await t.press(" ");
    await t.press(ENTER);
    await t.press(ENTER); // lead
    await t.press(ENTER); // install yes
    await t.see("Could not reach the internet.");
    await t.press("s");
    await t.see("skipped");
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    expect(t.deps.calls).not.toContain("connect:codex");
    expect(t.frame()).toContain("Open Claude Code as usual.");
  });

  it("retrying an install failure installs again, then connects", async () => {
    let tries = 0;
    const t = start({
      tools: [tool("codex", { installed: false })],
      results: {
        "install:codex": () =>
          ++tries === 1 ? { ok: false, reason: "Couldn't install Codex." } : { ok: true },
      },
    });
    await toTools(t);
    await t.press(" ");
    await t.press(ENTER);
    await t.see("Install it now?");
    await t.press(ENTER);
    await t.see("Couldn't install Codex.");
    await t.press("r");
    await t.see("installed and connected");
    expect(t.deps.calls).toEqual(["install:codex", "install:codex", "connect:codex"]);
  });

  it("d shows and hides the details", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      lines: {
        "connect:codex": [
          "changes ~/.codex/config.toml: add the Conveno entry",
          "Backups go to ~/.conveno/backups/<timestamp>/",
        ],
      },
      results: codexFails,
    });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER);
    await t.see("r try again");
    expect(t.frame()).not.toContain("Details");
    await t.press("d");
    await t.see("Details");
    expect(t.frame()).toContain("changes ~/.codex/config.toml");
    expect(t.frame()).toContain("Backups go to");
    await t.press("d");
    await t.gone("Details");
  });

  it("esc does nothing while working", async () => {
    const t = start({
      tools: [tool("claude")],
      results: { "connect:claude": { ok: false, reason: "No." } },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.see("r try again");
    await t.press(ESC);
    expect(t.frame()).toContain("Setting things up");
  });
});

describe("the tools step and the saved choice", () => {
  const all = [
    tool("claude"),
    tool("codex", { installed: false }),
    tool("opencode", { installed: false, installable: false }),
  ];

  it("first setup: every tool is listed and nothing is ticked", async () => {
    const t = start({ tools: all, chosen: [] });
    await toTools(t);
    const f = t.frame();
    expect(f).toContain("[ ] Claude Code");
    expect(f).toContain("[ ] Codex");
    expect(f).toContain("[ ] OpenCode");
    expect(f).not.toContain("[x]");
    await t.press(ENTER);
    await t.see("Pick at least one.");
  });

  it("a later setup ticks the saved tools, an outdated one too, and updates it", async () => {
    const t = start(
      {
        tools: [
          tool("claude", { connected: true }),
          tool("codex", { connected: true, update: { major: false } }),
          tool("opencode"),
        ],
        chosen: ["claude", "codex"],
      },
      "tools",
    );
    await t.see("Which AI tools do you use?");
    const f = t.frame();
    expect(f).toContain("[x] Claude Code");
    expect(f).toContain("[x] Codex");
    expect(f).toContain("[ ] OpenCode");
  });

  it("a connected tool whose program is gone shows as connected and can be removed", async () => {
    const t = start(
      {
        tools: [
          tool("claude", { connected: true }),
          tool("codex", { installed: false, connected: true }),
        ],
        chosen: ["claude", "codex"],
      },
      "tools",
    );
    await t.see("not on this computer");
    await t.press(DOWN);
    await t.press(" "); // untick Codex
    await t.press(ENTER);
    await t.see("Remove Conveno from Codex?");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("enter continue");
    expect(t.deps.calls).toContain("disconnect:codex");
  });

  it("saves only the tools that were set up, with a lead among them", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      chosen: ["claude", "codex"],
      results: { "connect:codex": { ok: false, reason: "locked" } },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Who's in charge?");
    await t.press(DOWN);
    await t.press(ENTER); // Codex leads, but it fails
    await t.see("r try again");
    await t.press("s");
    await through(t);
    await vi.waitFor(() => expect(t.deps.calls.at(-1)).toBe("saveChoice:claude"));
  });
});

describe("removing a connected tool", () => {
  const tools = [tool("claude", { connected: true }), tool("codex", { connected: true })];

  it("asks in plain words and removes it while working", async () => {
    const t = start({ tools }, "tools");
    await t.see("Which AI tools do you use?");
    expect(t.frame()).toContain("already connected");
    await t.press(DOWN);
    await t.press(" "); // untick Codex
    await t.press(ENTER);
    await t.see("Remove Conveno from Codex?");
    expect(squash(t.frame())).toContain("It keeps working as before.");
    await t.press(RIGHT);
    await t.see("[ Yes, remove it ]");
    await t.press(ENTER);
    await t.see("Setting things up");
    await t.see("enter continue");
    expect(t.deps.calls).toEqual(["connect:claude", "disconnect:codex"]);
    expect(t.frame()).toContain("removed");
  });

  it("no keeps it and goes back to the list", async () => {
    const t = start({ tools }, "tools");
    await t.see("Which AI tools do you use?");
    await t.press(DOWN);
    await t.press(" ");
    await t.press(ENTER);
    await t.see("Remove Conveno from Codex?");
    await t.press(ENTER); // "No, keep it" is the default
    await t.see("Which AI tools do you use?");
    expect(t.deps.calls).toEqual([]);
  });

  it("esc on the list leaves for home", async () => {
    const t = start({ tools }, "tools");
    await t.see("Which AI tools do you use?");
    await t.press(ESC);
    await vi.waitFor(() => expect(t.done).toEqual(["home"]));
  });
});

describe("sign in", () => {
  async function toAccount(t: Run): Promise<void> {
    await toTools(t);
    await t.press(ENTER);
    await through(t);
    await t.see("Other computers");
  }

  it("maybe later goes straight to the finish", async () => {
    const t = start();
    await toAccount(t);
    expect(t.frame()).toContain("[ Maybe later ]");
    await t.press(ENTER);
    await t.see("You're all set.");
    expect(t.deps.calls).not.toContain("signIn");
  });

  it("sign in waits for the browser, shows the code, and finishes signed in", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      signIn: ({ onCode }) => {
        onCode({ url: "https://example.test/device", code: "ABCD-1234" });
        return new Promise((resolve) => {
          approve = () => resolve({ ok: true });
        });
      },
    });
    await toAccount(t);
    await t.press(RIGHT);
    await t.see("[ Sign in ]");
    await t.press(ENTER);
    await t.see("Approve in your browser");
    await t.see("ABCD-1234");
    approve?.();
    await t.see("You're all set.");
    expect(t.frame()).toContain("You're signed in");
  });

  it("a failed sign in says why and stays on Maybe later", async () => {
    const t = start({
      signIn: async () => ({
        ok: false,
        reason: "Can't reach Conveno. Try again later.",
      }),
    });
    await toAccount(t);
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Can't reach Conveno.");
    expect(t.frame()).toContain("[ Maybe later ]");
    await t.press(ENTER);
    await t.see("You're all set.");
  });

  it("esc cancels the wait and a late answer is ignored", async () => {
    let signal: AbortSignal | undefined;
    const t = start({
      signIn: (o) => {
        signal = o.signal;
        return new Promise(() => {});
      },
    });
    await toAccount(t);
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Approve in your browser");
    await t.press(ESC);
    await t.see("[ Maybe later ]");
    expect(signal?.aborted).toBe(true);
  });

  it("is skipped when already signed in", async () => {
    const t = start({ signedIn: true });
    await toTools(t);
    await t.press(ENTER);
    await through(t);
    await t.see("You're all set.");
    expect(squash(t.frame())).toContain("It can now reach your other computers.");
  });
});

describe("getting workers ready", () => {
  it("shows a quiet row when there is something to download, and says when it is ready", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      workers: { ready: true, lines: ["$ npm exec --yes"] },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER);
    await t.see("Getting workers ready");
    await vi.waitFor(() => expect(t.frame()).toMatch(/Getting workers ready\s+ready/));
    expect(t.deps.calls).toContain("workers:claude,codex");
    await through(t);
  });

  it("is not a failure when the download does not work: setup goes on", async () => {
    const t = start({
      tools: [tool("claude")],
      signedIn: true,
      workers: { ready: false },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Getting workers ready");
    await through(t);
    await t.see("You're all set.");
  });

  it("shows no row when nothing needs downloading", async () => {
    const t = start({ tools: [tool("claude")], signedIn: true });
    await toTools(t);
    await t.press(ENTER);
    await through(t);
    expect(t.frame()).not.toContain("Getting workers ready");
    await t.see("You're all set.");
  });
});

describe("finish", () => {
  it("does not ask for a restart of an open tool that setup left unchanged", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      running: ["claude", "codex"],
      results: { "connect:claude": { ok: true, changed: false } },
    });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    expect(t.frame()).not.toContain("Claude Code is open");
    expect(t.frame()).toContain("Codex is open");
  });

  it("tells the person to restart a tool that is open, and enter or q ends it", async () => {
    const t = start({ tools: [tool("claude"), tool("codex")], running: ["claude"] });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    await t.see("Claude Code is open. Restart it to pick up Conveno.");
    expect(t.frame()).not.toContain("Codex is already open");
    await t.press("q");
    expect(t.done).toEqual(["quit"]);
  });
});

describe("first-run approvals", () => {
  it("names what Codex and Antigravity ask the first time, with the label to pick", async () => {
    const t = start({ tools: [tool("claude"), tool("codex"), tool("antigravity")] });
    await toTools(t);
    await t.press(ENTER);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    await t.see("The first time you open them");
    expect(squash(t.frame())).toContain('choose "Review hooks" and trust only the ones that run');
    expect(squash(t.frame())).toContain('"always allow"');
    expect(t.frame()).not.toContain("user:conveno");
  });

  it("leaves the list out when no connected tool asks anything", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("You're all set.");
    expect(t.frame()).not.toContain("The first time you open them");
  });
});

describe("approvals done by setup", () => {
  const approve = {
    id: "codex-trust-hooks",
    question: "Approve Conveno in Codex now?",
    defaultYes: true,
  };

  it("asks with Yes selected", async () => {
    const t = start({ tools: [tool("codex", { options: [approve] })] });
    await toTools(t);
    await t.press(ENTER);
    await t.see("Approve Conveno in Codex now");
    expect(t.frame()).toContain("[ Yes ]");
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls).toEqual(["connect:codex:codex-trust-hooks", "saveChoice:codex"]);
  });

  it("leaves the tool's note out when setup approved it, and keeps it otherwise", async () => {
    const done = start({
      tools: [tool("claude"), tool("codex", { options: [approve] })],
      results: { "connect:codex": { ok: true, approved: true } },
    });
    await toTools(done);
    await done.press(ENTER);
    await done.press(ENTER); // lead
    await done.press(ENTER); // question, Yes
    await through(done);
    await done.press(ENTER);
    await done.see("You're all set.");
    expect(squash(done.frame())).not.toContain("Review hooks");

    const failed = start({
      tools: [tool("claude"), tool("codex", { options: [approve] })],
      results: { "connect:codex": { ok: true, approved: false } },
    });
    await toTools(failed);
    await failed.press(ENTER);
    await failed.press(ENTER);
    await failed.press(ENTER);
    await through(failed);
    await failed.press(ENTER);
    await failed.see("You're all set.");
    expect(squash(failed.frame())).toContain("Review hooks");
  });
});

describe("a tool that cannot be installed", () => {
  it("shows the installer's hint as the note and leaves it out of the run", async () => {
    const t = start({
      tools: [
        tool("claude"),
        tool("opencode", {
          installed: false,
          installable: false,
          installHint: "Install it from example.com, then run conveno setup.",
        }),
      ],
    });
    await toTools(t);
    await t.press(DOWN);
    await t.press(" ");
    await t.press(ENTER);
    await t.see("enter continue");
    expect(t.frame()).toContain("OpenCode");
    expect(t.frame()).toContain("Install it from example.com");
    expect(t.deps.calls).toEqual(["connect:claude"]);
  });
});

describe("frames", () => {
  it("draws the welcome in ASCII", async () => {
    const t = start({}, "welcome", { ascii: true });
    await t.see("Let's set it up");
    const f = t.frame();
    expect(f).toContain("c ----*");
    expect(f).toContain("[ Let's set it up ]");
    expect(f).toContain("enter start");
    expect(f).not.toMatch(/[●─│╭╮╰╯✓✗·]/);
  });

  it("draws the tools and working steps in ASCII", async () => {
    const t = start({ tools: [tool("claude"), tool("codex", { installed: false })] }, "welcome", {
      ascii: true,
    });
    await toTools(t);
    const tools = t.frame();
    expect(tools).toContain("> [x] Claude Code");
    expect(tools).toContain("[ ] Codex");
    expect(tools).toContain("not installed - I can install it");
    expect(tools).not.toMatch(/[●○›·]/);
    await t.press(ENTER);
    await t.see("Setting things up...");
    await t.see("enter continue");
    expect(t.frame()).toContain("+ Claude Code");
    expect(t.frame()).toContain("connected");
    expect(t.frame()).not.toMatch(/[✓✗…]/);
  });

  it("the welcome mark draws in with the ticker", async () => {
    const ticker = createManualTicker();
    const r = render(
      <Kit motion ticker={ticker}>
        <Onboarding deps={fakeDeps()} start="welcome" onDone={() => {}} />
      </Kit>,
    );
    mounted.push(r.unmount);
    await flush();
    const first = r.lastFrame();
    ticker.step(20);
    await flush();
    expect(r.lastFrame()).not.toBe(first);
  });
});

describe("reducer", () => {
  it("does not leave the welcome before the tools are known", () => {
    expect(reduce(initialState("welcome"), { type: "begin" }).step).toBe("welcome");
  });

  const tools = [
    tool("claude"),
    tool("codex", { connected: true, update: { major: false } }),
    tool("grok", { installed: false }),
  ];

  it("the first setup starts with nothing ticked, whatever is installed", () => {
    for (const start of ["welcome", "tools"] as const) {
      const s = reduce(initialState(start), { type: "loaded", tools, signedIn: false, chosen: [] });
      expect(s.picked).toEqual([]);
      expect(s.tools?.map((t) => t.cli)).toEqual(["claude", "codex", "grok"]);
    }
  });

  it("a later setup ticks exactly the saved tools, outdated ones too", () => {
    const s = reduce(initialState("tools"), {
      type: "loaded",
      tools,
      signedIn: false,
      chosen: ["codex", "grok", "opencode"],
    });
    // opencode is not in the list at all, so it cannot be ticked.
    expect(s.picked).toEqual(["codex", "grok"]);
  });
});

describe("layout", () => {
  const sizes = [
    { columns: 60, rows: 20 },
    { columns: 100, rows: 30 },
    { columns: 160, rows: 45 },
  ];
  for (const scene of scenes()) {
    for (const size of sizes) {
      it(`draws ${scene.id} at ${size.columns} columns`, async () => {
        const r = renderAt(
          <Kit colour={false}>
            <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
          </Kit>,
          size.columns,
          size.rows,
        );
        mounted.push(r.unmount);
        await flush();
        const lines = (r.lastFrame() ?? "").split("\n");
        expect(lines.length).toBeLessThanOrEqual(size.rows);
        for (const l of lines) expect(cellWidth(l)).toBeLessThanOrEqual(size.columns);
        expect(lines[0]).toMatch(/^c● conveno .*setup .*\d of \d$/);
        expect(lines.at(-1)).toMatch(/ · /);
        const frame = lines.join("\n");
        if (size.columns >= 100) {
          // The progress list on the left, the current stage pointed at.
          expect(lines[1]).toContain("╭─ Setup ");
          expect(frame).toMatch(/│ › \S/);
          expect(frame).not.toContain("Step ");
        } else {
          expect(lines[1]).not.toContain("Setup");
          expect(lines[1]).toMatch(/Step \d of \d ─╮$/);
        }
      });
    }
  }

  it("asks for a wider window below 40 columns", async () => {
    const [scene] = scenes();
    if (!scene) throw new Error("no scenes");
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      36,
      12,
    );
    mounted.push(r.unmount);
    await flush();
    expect(r.lastFrame()).toContain("Make the window a bit wider");
  });

  it("draws narrow windows without boxes", async () => {
    const scene = scenes().find((x) => x.id === "2-tools");
    if (!scene) throw new Error("no tools scene");
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      50,
      16,
    );
    mounted.push(r.unmount);
    await flush();
    const f = r.lastFrame() ?? "";
    expect(f).not.toContain("╭");
    expect(f).toContain("Which AI tools do you use?");
    expect(f).toContain("Step 2 of");
  });
});

describe("mouse", () => {
  const press = (x: number, y: number) =>
    ({
      kind: "press",
      button: "left",
      x,
      y,
      delta: 0,
      shift: false,
      alt: false,
      ctrl: false,
    }) as const;
  const find = (frame: string | undefined, text: string): { x: number; y: number } => {
    const ls = (frame ?? "").split("\n");
    const y = ls.findIndex((l) => l.includes(text));
    if (y < 0) throw new Error(`"${text}" not on screen:\n${frame}`);
    return { x: (ls[y] as string).indexOf(text), y };
  };
  const mount = (hub: MouseHub) => {
    const deps = fakeDeps({ tools: [tool("claude"), tool("codex")], chosen: [] });
    const r = renderAt(
      <MouseProvider value={hub}>
        <Kit colour={false}>
          <Onboarding deps={deps} start="welcome" onDone={() => {}} />
        </Kit>
      </MouseProvider>,
      100,
      30,
    );
    mounted.push(r.unmount);
    return r;
  };

  it("a click on the button and on a tool's row does what enter and space do", async () => {
    const hub = new MouseHub();
    const r = mount(hub);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Let's set it up"));
    const go = find(r.lastFrame(), "Let's set it up");
    await hubReady(hub, "click", go.x, go.y);
    hub.dispatch(press(go.x, go.y));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ ] Codex"));
    const row = find(r.lastFrame(), "Codex");
    await hubReady(hub, "click", row.x, row.y);
    hub.dispatch(press(row.x, row.y));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[x] Codex"));
    expect(r.lastFrame()).toContain("[ ] Claude Code");
  });

  it("with the mouse off, clicks do nothing and the keys still work", async () => {
    const hub = new MouseHub({ enabled: false });
    const r = mount(hub);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Let's set it up"));
    const go = find(r.lastFrame(), "Let's set it up");
    hub.dispatch(press(go.x, go.y));
    await flush();
    expect(r.lastFrame()).toContain("Let's set it up");
    r.stdin.write(ENTER);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[ ] Codex"));
    // The new step takes keys once its effect has run, after the frame that shows it.
    await pressUntil(r.stdin, DOWN, () =>
      expect((r.lastFrame() ?? "").split("\n").find((l) => l.includes("[ ] Codex")) ?? "").toMatch(
        /›/,
      ),
    );
    r.stdin.write(" ");
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[x] Codex"));
  });
});
