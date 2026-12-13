import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Kit, renderAt } from "../kit/harness.js";
import { cellWidth } from "../kit/text.js";
import { createManualTicker } from "../kit/ticker.js";
import { MouseHub } from "../mouse.js";
import { LINK_TEXT, type LinkView } from "../pair.js";
import { flush, hubReady, pressUntil } from "../test-helpers.js";
import { MouseProvider } from "../ui.js";
import { ALL_SET, FIRST_COMPUTER_TEXT, WELCOME_LINE } from "./copy.js";
import { type FakeDeps, type FakeOptions, fakeDeps, scenes, tool } from "./fakes.js";
import { Onboarding, type OnboardingResult } from "./index.js";
import { OnboardingView } from "./onboarding.js";
import { initialState, reduce, removedTools } from "./state.js";

const ENTER = "\r";
const ESC = "\u001b";
const DOWN = "\u001b[B";
const RIGHT = "\u001b[C";
const LEFT = "\u001b[D";
const UP = "\u001b[A";
const TAB = "\t";
const SHIFT_TAB = "\u001b[Z";
const ACCESS_TITLE = "What may background helpers do?";

interface Run {
  deps: FakeDeps;
  stdin: { write(s: string): void };
  frame(): string;
  done: OnboardingResult[];
  press(key: string): Promise<void>;
  see(text: string): Promise<void>;
  /** Like `see`, without answering the helper access question on the way. */
  look(text: string): Promise<void>;
  gone(text: string): Promise<void>;
  unmount(): void;
}

/** The card's text on one line, so a sentence the screen wrapped still matches. */
const squash = (f: string): string => f.replace(/[│|]/g, " ").replace(/\s+/g, " ");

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
    // The helper access question comes before the work. Tests that are about something later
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

/** On the tools list: jump to the buttons (right) and press Next. */
async function next(t: Run): Promise<void> {
  await t.press(RIGHT);
  await t.press(ENTER);
}

/** Welcome -> tools. */
async function toTools(t: Run): Promise<void> {
  await t.see("Let's set it up");
  await t.press(ENTER);
  await t.see("Which AI tools do");
}

/** Wait for the working rows to settle, then continue. */
async function through(t: Run): Promise<void> {
  await t.see("enter continue");
  await t.press(ENTER);
}

describe("happy path", () => {
  it("one tool: no questions, connects and finishes with no tip line", async () => {
    const t = start({ tools: [tool("claude")] });
    await t.see(WELCOME_LINE);
    await toTools(t);
    expect(t.frame()).toContain("[x] Claude Code");
    await next(t);
    await t.see("Setting things up");
    await through(t);
    await t.see("Other computers");
    await t.press(ENTER); // Maybe later
    await t.see("Conveno is ready.");
    expect(t.frame()).not.toContain("as usual");
    expect(t.frame()).not.toContain("Run conveno");
    expect(t.frame()).not.toMatch(/try:/);
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude"]);
    await t.press(ENTER);
    expect(t.done).toEqual(["home"]);
  });

  it("shows the terms line at the end, records it and reports the result once", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await next(t);
    await through(t);
    await t.see("Other computers");
    await t.press(ENTER); // Maybe later
    await t.see("Conveno is ready.");
    expect(t.frame()).toContain("By using Conveno you agree to:");
    expect(t.frame()).toContain("https://conveno.dev/terms");
    expect(t.frame()).toContain("https://conveno.dev/privacy");
    expect(t.deps.usage).toEqual(["notice", "done:ok:claude"]);
  });

  it("three tools: no extra question, goes on to the work, and saves the tools", async () => {
    const t = start({ tools: [tool("claude"), tool("codex"), tool("grok")] });
    await toTools(t);
    await next(t);
    await t.look("What may background helpers do?");
    expect(t.frame()).not.toMatch(/lead|in charge/i);
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(t.frame()).not.toContain("as usual");
    expect(t.deps.calls).toEqual([
      "connect:claude",
      "connect:codex",
      "connect:grok",
      "saveChoice:claude,codex,grok",
    ]);
  });

  it("won't go on with nothing picked", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await t.press(" "); // untick
    await next(t);
    await t.see("Pick at least one.");
    expect(t.frame()).toContain("Which AI tools do");
  });
});

describe("helper access", () => {
  it("asks before the work, preselects the default and saves it", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await next(t);
    await t.look("What may background helpers do?");
    expect(squash(t.frame())).toContain("› Edit");
    expect(squash(t.frame())).toContain("look, no changes");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    await t.see("Other computers");
    expect(t.deps.access).toEqual(["edit"]);
  });

  it("starts on the saved choice and saves the one picked", async () => {
    const t = start({ tools: [tool("claude")], workerAccess: "full" });
    await toTools(t);
    await next(t);
    await t.look("What may background helpers do?");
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
    await next(t);
    await t.look("What may background helpers do?");
    await t.press(ESC);
    await t.look("Which AI tools do");
  });
});

describe("questions", () => {
  const codexMissing = [tool("claude"), tool("codex", { installed: false })];

  async function pickCodex(t: Run): Promise<void> {
    await toTools(t);
    expect(t.frame()).not.toContain("not installed");
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
  }

  it("install yes: installs first, then connects", async () => {
    const t = start({ tools: codexMissing });
    await pickCodex(t);
    await t.see("Codex isn't installed. Install");
    expect(t.frame()).toContain("[ Yes ]");
    await t.press(ENTER);
    await t.see("installed and connected");
    await through(t);
    await vi.waitFor(() => expect(t.deps.calls.at(-1)).toBe("saveChoice:claude,codex"));
    expect(t.deps.calls.indexOf("install:codex")).toBeLessThan(
      t.deps.calls.indexOf("connect:codex"),
    );
  });

  it("install no: the tool is dropped from the run", async () => {
    const t = start({ tools: codexMissing });
    await pickCodex(t);
    await t.see("Install it now?");
    await t.press(RIGHT);
    await t.see("[ No ]");
    await t.press(ENTER);
    await t.see("Setting things up");
    await through(t);
    expect(t.frame()).not.toContain("Codex");
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude"]);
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
    await next(t);
    await t.see("The extra setup needs");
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
    await next(t);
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
    await next(t);
    await t.see("Do the other thing?");
  });

  it("an OpenCode 1 update asks first, in plain words, and defaults to no", async () => {
    const t = start({ tools: [tool("opencode", { update: { major: true } })] });
    await toTools(t);
    expect(t.frame()).not.toContain("needs an update");
    await next(t);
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
    await next(t);
    await t.see("First?");
    await t.press(ENTER);
    await t.see("Second?");
    await t.press(ESC);
    await t.see("First?");
    await t.press(ESC);
    await t.see("Which AI tools do");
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
    await next(t);
    await t.see("Couldn't connect Codex. Its");
    expect(t.frame()).toContain("[ Try again ]");
    expect(t.frame()).not.toContain("enter continue");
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
    await next(t);
    await t.press(ENTER); // install yes
    await t.see("Could not reach the internet.");
    await t.press("s");
    await t.see("skipped");
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(t.deps.calls).not.toContain("connect:codex");
    expect(squash(t.frame())).not.toContain("as usual");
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
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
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
    await next(t);
    await t.press(ENTER);
    await t.see("[ Try again ]");
    expect(t.frame()).not.toContain("changes ~/.codex/config.toml");
    await t.press("d");
    await t.see("changes ~/.codex/config.toml");
    expect(t.frame()).toContain("Backups go to");
    await t.press("d");
    await t.gone("changes ~/.codex/config.toml");
  });

  it("esc does nothing while working", async () => {
    const t = start({
      tools: [tool("claude")],
      results: { "connect:claude": { ok: false, reason: "No." } },
    });
    await toTools(t);
    await next(t);
    await t.see("[ Try again ]");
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
    await next(t);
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
    await t.look("[x] Claude Code");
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
    await t.see("Which AI tools do");
    await t.press(DOWN);
    await t.press(" "); // untick Codex
    await next(t);
    await t.see("Remove Conveno from Codex?");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("enter continue");
    expect(t.deps.calls).toContain("disconnect:codex");
  });

  it("saves only the tools that were set up", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      chosen: ["claude", "codex"],
      results: { "connect:codex": { ok: false, reason: "locked" } },
    });
    await toTools(t);
    await next(t);
    await t.see("[ Try again ]");
    await t.press("s");
    await through(t);
    await vi.waitFor(() => expect(t.deps.calls.at(-1)).toBe("saveChoice:claude"));
  });
});

describe("removing a connected tool", () => {
  const tools = [tool("claude", { connected: true }), tool("codex", { connected: true })];

  it("asks in plain words and removes it while working", async () => {
    const t = start({ tools }, "tools");
    await t.see("Which AI tools do");
    await t.press(DOWN);
    await t.press(" "); // untick Codex
    await next(t);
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
    await t.see("Which AI tools do");
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
    await t.see("Remove Conveno from Codex?");
    await t.press(ENTER); // "No, keep it" is the default
    await t.see("Which AI tools do");
    expect(t.deps.calls).toEqual([]);
  });

  it("esc on the list leaves for home", async () => {
    const t = start({ tools }, "tools");
    await t.see("Which AI tools do");
    await t.press(ESC);
    await vi.waitFor(() => expect(t.done).toEqual(["home"]));
  });
});

describe("sign in", () => {
  async function toAccount(t: Run): Promise<void> {
    await toTools(t);
    await next(t);
    await through(t);
    await t.see("Other computers");
  }

  it("maybe later goes straight to the finish", async () => {
    const t = start();
    await toAccount(t);
    expect(t.frame()).toContain("[ Maybe later ]");
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(t.deps.calls).not.toContain("signIn");
  });

  /** Sign in, then the screen after it, as the daemon would report it. */
  async function signedIn(t: Run, approve: () => void): Promise<void> {
    await toAccount(t);
    await t.press(RIGHT);
    await t.see("[ Sign in ]");
    await t.press(ENTER);
    await t.see("Approve in your browser");
    approve();
  }

  it("sign in waits for the browser, shows the code, then asks the service where this computer stands", async () => {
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
    await t.see(ALL_SET);
    expect(t.deps.calls).toContain("membership");
  });

  it("the first computer is told so, with nothing to link and a Done button", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "first" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
    });
    await signedIn(t, () => approve?.());
    await t.see(ALL_SET);
    const f = squash(t.frame());
    expect(f).toContain(FIRST_COMPUTER_TEXT);
    expect(f).toContain("[ Done ]");
    expect(f).not.toContain("Other computers in Conveno");
    expect(t.deps.calls).not.toContain("startLink");
    await t.press(ENTER);
    expect(t.done).toEqual(["home"]);
  });

  it("a computer the plan turned away says so instead of that it isn't linked yet", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "limit" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
    });
    await signedIn(t, () => approve?.());
    await t.see("Conveno is ready.");
    expect(squash(t.frame())).toContain(LINK_TEXT.limit);
    expect(squash(t.frame())).not.toContain("isn't linked yet");
  });

  it("a computer whose login ended is asked to sign in again", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "signed_out" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
    });
    await signedIn(t, () => approve?.());
    await t.see("Sign in again");
  });

  it("a computer that is not in the list goes straight to Link this computer and asks", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "new", name: "Dev-PC" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
    });
    await signedIn(t, () => approve?.());
    await t.see("Link this computer");
    await vi.waitFor(() => expect(t.deps.calls).toContain("startLink"));
    expect(squash(t.frame())).toContain(LINK_TEXT.waiting);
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
    await t.see("Conveno is ready.");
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
    await next(t);
    await through(t);
    await t.see("Conveno is ready.");
    expect(squash(t.frame())).not.toContain("reach your other computers");
  });
});

describe("linking this computer after sign in", () => {
  const view = (status: Partial<LinkView["status"]>, sawNumber = false): LinkView => ({
    status: { linkId: "l1", state: "waiting", ...status },
    sawNumber,
  });
  const peer = { deviceId: "01KB0000000000000000000002" as never, name: "Office laptop" };

  /** Through the tools and the sign in, to the Link this computer card. */
  async function toLink(opts: FakeOptions = {}): Promise<Run> {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "new", name: "Dev-PC" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
      ...opts,
    });
    await toTools(t);
    await next(t);
    await through(t);
    await t.see("Other computers");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Approve in your browser");
    approve?.();
    await vi.waitFor(() => expect(t.deps.calls).toContain("startLink"), { timeout: 2000 });
    t.deps.link.push(view({ online: 2 }));
    await t.look(LINK_TEXT.waiting);
    return t;
  }

  it("Cancel and esc both stop the link", async () => {
    const t = await toLink();
    await t.press(ENTER);
    await vi.waitFor(() => expect(t.deps.calls).toContain("answerLink:false"));
    await t.press(ESC);
    await vi.waitFor(() =>
      expect(t.deps.calls.filter((c) => c === "answerLink:false")).toHaveLength(2),
    );
  });

  it("says none of the other computers is on, and offers the web when it is set up", async () => {
    const t = await toLink();
    t.deps.link.push(view({ online: 0, web: true }));
    await t.look(LINK_TEXT.none);
    expect(squash(t.frame())).toContain(LINK_TEXT.web);
  });

  it("shows the web code next to the web line", async () => {
    const t = await toLink();
    t.deps.link.push(view({ online: 1, web: true, webCode: "123 456" }));
    await t.look("123 456");
    expect(squash(t.frame())).toContain(`${LINK_TEXT.web} Check it shows 123 456.`);
  });

  it("says choose, not no, on the number screen's key bar", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "confirm", sas: "4821 0937", peer }, true));
    await t.look("4821 0937");
    expect(keybar(t)).toContain("enter choose");
    expect(keybar(t)).not.toContain("enter no");
  });

  it("shows the number with No in front, and answers yes only when moved to it", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "confirm", sas: "4821 0937", peer }, true));
    await t.look("4821 0937");
    expect(squash(t.frame())).toContain("Office laptop");
    expect(t.frame()).toContain("[ No ]");
    await t.press(LEFT);
    expect(t.frame()).toContain("[ Yes, same number ]");
    await t.press(ENTER);
    await vi.waitFor(() => expect(t.deps.calls).toContain("answerLink:true"));
    t.deps.link.push(view({ state: "waiting_peer", sas: "4821 0937", peer }, true));
    await t.look("Waiting for Office laptop");
  });

  it("No on the number stops the link", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "confirm", sas: "4821 0937", peer }, true));
    await t.look("4821 0937");
    await t.press(ENTER);
    await vi.waitFor(() => expect(t.deps.calls).toContain("answerLink:false"));
  });

  it("says it is linked, then goes on to the last screen without the sign in line", async () => {
    const t = await toLink({ peers: ["Office laptop", "Home PC"] });
    t.deps.link.push(view({ state: "done", peer }, true));
    await t.look("Office laptop and Home PC");
    await t.press(ENTER);
    await t.see("Open Conveno");
    expect(squash(t.frame())).not.toContain("You're signed in");
    await t.press(ENTER);
    expect(t.done).toEqual(["home"]);
  });

  it("says how it ended and tries again from the first button", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "failed", reason: "declined", peer }));
    await t.look("said no");
    expect(t.frame()).toContain("[ Try again ]");
    await t.press(ENTER);
    await vi.waitFor(() => expect(t.deps.calls.filter((c) => c === "startLink")).toHaveLength(2));
  });

  it("Not now leaves for the last screen, which says this computer is not linked", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "failed", reason: "timeout" }));
    await t.look("Time ran out");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.look("isn't linked yet");
  });

  it("shows the plan's limit instead of Try again", async () => {
    const t = await toLink();
    t.deps.link.push(view({ state: "failed", reason: "device_limit" }));
    await t.look(LINK_TEXT.limit);
    expect(t.frame()).not.toContain("Try again");
  });

  it("goes on without linking when the service cannot say where this computer stands", async () => {
    let approve: (() => void) | undefined;
    const t = start({
      membership: { kind: "unknown" },
      signIn: () => new Promise((resolve) => (approve = () => resolve({ ok: true }))),
    });
    await toTools(t);
    await next(t);
    await through(t);
    await t.see("Other computers");
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.see("Approve in your browser");
    approve?.();
    await t.see("You're signed in.");
    expect(t.deps.calls).not.toContain("startLink");
  });

  it("says what to do when nobody has answered for a while", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      const t = await toLink();
      expect(squash(t.frame())).not.toContain(LINK_TEXT.quiet);
      await vi.advanceTimersByTimeAsync(20_000);
      await t.look(LINK_TEXT.quiet);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("getting helpers ready", () => {
  it("shows a quiet row when there is something to download, and says when it is ready", async () => {
    const t = start({
      tools: [tool("claude"), tool("codex")],
      workers: { ready: true, lines: ["$ npm exec --yes"] },
    });
    await toTools(t);
    await next(t);
    await t.press(ENTER);
    await t.see("Getting helpers ready");
    await vi.waitFor(() => expect(t.frame()).toMatch(/Getting helpers ready\s+ready/));
    expect(t.deps.calls).toContain("helpers:claude,codex");
    await through(t);
  });

  it("is not a failure when the download does not work: setup goes on", async () => {
    const t = start({
      tools: [tool("claude")],
      signedIn: true,
      workers: { ready: false },
    });
    await toTools(t);
    await next(t);
    await t.see("Getting helpers ready");
    await through(t);
    await t.see("Conveno is ready.");
  });

  it("shows no row when nothing needs downloading", async () => {
    const t = start({ tools: [tool("claude")], signedIn: true });
    await toTools(t);
    await next(t);
    await through(t);
    expect(t.frame()).not.toContain("Getting helpers ready");
    await t.see("Conveno is ready.");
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
    await next(t);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(squash(t.frame())).not.toContain("Claude Code is open");
    expect(squash(t.frame())).toContain("Codex is open");
  });

  it("tells the person to restart a tool that is open, and enter or q ends it", async () => {
    const t = start({ tools: [tool("claude"), tool("codex")], running: ["claude"] });
    await toTools(t);
    await next(t);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    await t.see("Claude Code is open");
    expect(t.frame()).not.toContain("Codex is already open");
    await t.press("q");
    expect(t.done).toEqual(["quit"]);
  });
});

describe("first-run approvals", () => {
  it("names what Codex asks the first time, with the label to pick, and nothing for Antigravity", async () => {
    const t = start({ tools: [tool("claude"), tool("codex"), tool("antigravity")] });
    await toTools(t);
    await next(t);
    await t.press(ENTER);
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    await t.see("The first time you");
    expect(squash(t.frame())).toContain('choose "Review hooks" and trust only the ones that run');
    // Setup already wrote Antigravity's allow rule, so it has nothing to approve.
    expect(squash(t.frame())).not.toContain("always allow");
    expect(t.frame()).not.toContain("user:conveno");
  });

  it("leaves the list out when no connected tool asks anything", async () => {
    const t = start({ tools: [tool("claude")] });
    await toTools(t);
    await next(t);
    await through(t);
    await t.press(ENTER);
    await t.see("Conveno is ready.");
    expect(t.frame()).not.toContain("The first time you");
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
    await next(t);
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
    await next(done);
    await done.press(ENTER); // question, Yes
    await through(done);
    await done.press(ENTER);
    await done.see("Conveno is ready.");
    expect(squash(done.frame())).not.toContain("Review hooks");

    const failed = start({
      tools: [tool("claude"), tool("codex", { options: [approve] })],
      results: { "connect:codex": { ok: true, approved: false } },
    });
    await toTools(failed);
    await next(failed);
    await failed.press(ENTER);
    await failed.press(ENTER);
    await through(failed);
    await failed.press(ENTER);
    await failed.see("Conveno is ready.");
    expect(squash(failed.frame())).toContain("Review hooks");
  });
});

describe("a tool that cannot be installed", () => {
  const opencode = tool("opencode", {
    installed: false,
    installable: false,
    installHint: "Install it from example.com, then run conveno setup.",
  });

  /** Claude Code and OpenCode ticked, on the card that asks about OpenCode. */
  async function toCard(t: Run): Promise<void> {
    await toTools(t);
    await t.press(DOWN);
    await t.press(DOWN);
    await t.press(" "); // OpenCode
    await next(t);
    await t.look("OpenCode isn't installed");
  }

  it("asks instead of skipping silently, with the installer's hint", async () => {
    const t = start({ tools: [tool("claude"), opencode] });
    await toCard(t);
    expect(squash(t.frame())).toContain("Install it from example.com");
    expect(t.frame()).toContain("[ Skip it ]");
    expect(t.frame()).toContain("Back to the list");
  });

  it("skip it (the default) drops the tool and goes on without it", async () => {
    const t = start({ tools: [tool("claude"), opencode] });
    await toCard(t);
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude"]);
    expect(t.frame()).not.toContain("OpenCode");
  });

  it("back to the list returns to the tools with the picks kept", async () => {
    const t = start({ tools: [tool("claude"), opencode] });
    await toCard(t);
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.look("Which AI tools do");
    expect(t.frame()).toContain("[x] Claude Code");
    expect(t.frame()).toContain("[x] OpenCode");
  });

  it("says what to do when the installer has no hint", async () => {
    const t = start({ tools: [tool("claude"), { ...opencode, installHint: undefined as never }] });
    await toCard(t);
    expect(squash(t.frame())).toContain("Install it, then open");
  });

  it("when everything picked is dropped, the list comes back with a notice", async () => {
    const t = start({ tools: [opencode], chosen: [] });
    await toTools(t);
    await t.press(DOWN);
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
    await t.look("OpenCode isn't installed");
    await t.press(ENTER);
    await t.look("Pick a tool to");
    expect(t.frame()).toContain("Which AI tools do");
  });
});

/** The key bar, the last row. */
const keybar = (t: Run): string => squash(t.frame().split("\n").at(-1) ?? "").trim();

describe("keys", () => {
  const several = { tools: [tool("claude"), tool("codex"), tool("opencode")], chosen: [] };

  it("space and enter both tick and untick the row with the focus", async () => {
    const t = start(several);
    await toTools(t);
    expect(t.frame()).not.toContain("[x]");
    await t.press(" ");
    await t.look("[x] Claude Code");
    await t.press(" ");
    await t.look("[ ] Claude Code");
    await t.press(ENTER);
    await t.look("[x] Claude Code");
    await t.press(ENTER);
    await t.look("[ ] Claude Code");
    // Enter on a row never submits.
    expect(t.frame()).toContain("Which AI tools do");
  });

  it("lists every tool with no detail beside it", async () => {
    const t = start({
      tools: [tool("claude", { connected: true }), tool("codex", { installed: false })],
    });
    await toTools(t);
    const rows = t
      .frame()
      .split("\n")
      .filter((l) => /\[.\]/.test(l));
    expect(rows).toHaveLength(5);
    for (const r of rows) expect(squash(r).trim()).toMatch(/^[›]? ?\[.\] [A-Za-z0-9. ()]+$/);
    expect(t.frame()).not.toMatch(/installed|on this computer|already|update/);
  });

  it("down and j move through the list, then onto the Next button; up and k come back", async () => {
    const t = start(several);
    await toTools(t);
    expect(keybar(t)).toBe("space pick · ↓ next · esc back · ctrl+c quit");
    await t.press(DOWN);
    await t.look("› [ ] Codex");
    await t.press("j");
    await t.look("› [ ] OpenCode");
    await t.press("j");
    await t.press("j");
    await t.look("› [ ] Grok Build");
    // From the last row onto the primary button.
    await t.press(DOWN);
    await t.look("enter next · ↑ list · esc back");
    expect(t.frame()).toContain("[ Next ]");
    expect(t.frame()).not.toContain("›");
    await t.press(UP);
    await t.look("› [ ] Grok Build");
    await t.press("k");
    await t.look("› [ ] Antigravity");
    expect(keybar(t)).toContain("space pick");
  });

  it("tab goes forward and shift+tab back, like down and up", async () => {
    const t = start(several);
    await toTools(t);
    await t.press(TAB);
    await t.look("› [ ] Codex");
    await t.press(SHIFT_TAB);
    await t.look("› [ ] Claude Code");
    for (let i = 0; i < 5; i++) await t.press(TAB);
    await t.look("enter next");
    await t.press(SHIFT_TAB);
    await t.look("› [ ] Grok Build");
  });

  it("right jumps from the list to the buttons; left and right move between them", async () => {
    const t = start(several);
    await toTools(t);
    await t.press(RIGHT);
    await t.look("[ Next ]");
    await t.press(RIGHT);
    await t.look("[ Back ]");
    expect(keybar(t)).toContain("enter back");
    await t.press(LEFT);
    await t.look("[ Next ]");
  });

  it("enter on Next with nothing ticked says so in the card and keeps the focus there", async () => {
    const t = start(several);
    await toTools(t);
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.look("Pick at least one.");
    expect(t.frame()).toContain("Which AI tools do");
    expect(t.frame()).toContain("[ Next ]");
    expect(keybar(t)).toContain("enter next");
    await t.press(ENTER);
    await t.look("Pick at least one.");
    // Ticking something clears it.
    await t.press(UP);
    await t.press(" ");
    await t.gone("Pick at least one.");
  });

  it("the Back button goes back like esc", async () => {
    const t = start(several);
    await toTools(t);
    await t.press(RIGHT);
    await t.press(RIGHT);
    await t.press(ENTER);
    await t.look("Let's set it up");
  });

  it("esc goes back from the list", async () => {
    const t = start(several);
    await toTools(t);
    await t.press(ESC);
    await t.look("Let's set it up");
  });

  it("single lists: down moves, space and enter choose and go on", async () => {
    const t = start({ tools: [tool("claude"), tool("codex")] });
    await toTools(t);
    await next(t);
    await t.look("What may background helpers do?");
    expect(keybar(t)).toBe("↑↓ move · enter choose · esc back · ctrl+c quit");
    await t.press("k");
    await t.look("› Read only");
    await t.press(" ");
    await t.look("Setting things up");
  });

  it("yes and no cards: left, right and tab choose, enter presses, y and n answer at once", async () => {
    const t = start({
      tools: [
        tool("claude", { options: [{ id: "a", question: "First?" }] }),
        tool("codex", { options: [{ id: "b", question: "Second?" }] }),
      ],
    });
    await toTools(t);
    await next(t);
    await t.look("First?");
    expect(t.frame()).toContain("[ No ]");
    await t.press(LEFT);
    await t.look("[ Yes ]");
    await t.press(TAB);
    await t.look("[ No ]");
    await t.press("y");
    await t.look("Second?");
    await t.press("n");
    await t.see("Setting things up");
    await through(t);
    expect(t.deps.calls[0]).toBe("connect:claude:a");
    expect(t.deps.calls[1]).toBe("connect:codex");
  });

  it("the remove card: keeps by default, y removes", async () => {
    const t = start(
      { tools: [tool("claude", { connected: true }), tool("codex", { connected: true })] },
      "tools",
    );
    await t.look("[x] Codex");
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
    await t.look("Remove Conveno from Codex?");
    expect(t.frame()).toContain("[ No, keep it ]");
    await t.press("y");
    await through(t);
    expect(t.deps.calls).toContain("disconnect:codex");
  });
});

describe("failures and buttons", () => {
  const twoTools = { tools: [tool("claude"), tool("codex")] };
  const fails = (times: number): FakeOptions["results"] => {
    let n = 0;
    return {
      "connect:codex": () =>
        ++n <= times
          ? { ok: false, reason: "Couldn't connect Codex. Close Codex and try again." }
          : { ok: true },
    };
  };

  async function toFailure(t: Run): Promise<void> {
    await toTools(t);
    await next(t);
    await t.see("[ Try again ]");
  }

  it("a failed row shows its reason and the buttons, with Try again focused", async () => {
    const t = start({ ...twoTools, results: fails(1) });
    await toFailure(t);
    expect(squash(t.frame())).toContain("Couldn't connect Codex. Close");
    expect(t.frame()).toContain("Skip");
    expect(t.frame()).toContain("Details");
    expect(t.frame()).not.toContain("Continue");
    expect(keybar(t)).toContain("enter try again");
  });

  it("enter on Try again retries; the failure goes away", async () => {
    const t = start({ ...twoTools, results: fails(1) });
    await toFailure(t);
    await t.press(ENTER);
    await through(t);
    expect(t.deps.calls.filter((c) => c === "connect:codex")).toHaveLength(2);
  });

  it("right and enter press Skip", async () => {
    const t = start({ ...twoTools, results: fails(5) });
    await toFailure(t);
    await t.press(RIGHT);
    await t.look("[ Skip ]");
    await t.press(ENTER);
    await t.look("skipped");
    await through(t);
    await t.press(ENTER); // maybe later
    await t.look("Conveno is ready.");
    expect(t.deps.calls).not.toContain("saveChoice:claude,codex");
  });

  it("the Details button shows and hides the details, like d", async () => {
    const t = start({
      ...twoTools,
      results: fails(5),
      lines: { "connect:codex": ["changes ~/.codex/config.toml"] },
    });
    await toFailure(t);
    await t.press(RIGHT);
    await t.press(RIGHT);
    await t.look("[ Details ]");
    await t.press(ENTER);
    await t.look("changes ~/.codex/config.toml");
    await t.press(ENTER);
    await t.gone("changes ~/.codex/config.toml");
  });

  it("a failed removal gets the same buttons", async () => {
    const t = start(
      {
        tools: [tool("claude", { connected: true }), tool("codex", { connected: true })],
        results: {
          "disconnect:codex": {
            ok: false,
            reason: "Couldn't remove Codex. Close Codex and try again.",
          },
        },
      },
      "tools",
    );
    await t.look("[x] Codex");
    await t.press(DOWN);
    await t.press(" ");
    await next(t);
    await t.look("Remove Conveno from Codex?");
    await t.press("y");
    await t.see("[ Try again ]");
    expect(squash(t.frame())).toContain("Couldn't remove Codex.");
    expect(t.frame()).toContain("couldn't remove");
  });

  it("nothing connected: says so, offers the list, and a second run saves its choice", async () => {
    let n = 0;
    const t = start({
      tools: [tool("claude")],
      results: {
        "connect:claude": () => (++n === 1 ? { ok: false, reason: "No." } : { ok: true }),
      },
    });
    await toTools(t);
    await next(t);
    await t.see("[ Try again ]");
    await t.press(RIGHT);
    await t.press(ENTER); // skip
    await through(t);
    await t.look("Nothing was set up.");
    expect(t.frame()).not.toContain("Conveno is ready.");
    expect(t.frame()).toContain("[ Back to the list ]");
    expect(t.frame()).not.toContain("Other computers");
    expect(t.deps.calls).toEqual(["connect:claude"]);
    await t.press(ENTER);
    await t.look("[x] Claude Code");
    await next(t);
    await through(t);
    await t.press(ENTER); // maybe later
    await t.look("Conveno is ready.");
    expect(t.deps.calls.at(-1)).toBe("saveChoice:claude");
  });

  it("nothing connected: the Quit button leaves, and so does q", async () => {
    const make = async (): Promise<Run> => {
      const t = start({
        tools: [tool("claude")],
        results: { "connect:claude": { ok: false, reason: "No." } },
      });
      await toTools(t);
      await next(t);
      await t.see("[ Try again ]");
      await t.press("s");
      await through(t);
      await t.look("Nothing was set up.");
      return t;
    };
    const a = await make();
    await a.press(RIGHT);
    await a.press(ENTER);
    expect(a.done).toEqual(["quit"]);
    const b = await make();
    await b.press("q");
    expect(b.done).toEqual(["quit"]);
  });

  it("the finish button opens home", async () => {
    const t = start({ tools: [tool("claude")], signedIn: true });
    await toTools(t);
    await next(t);
    await through(t);
    await t.look("[ Open Conveno ]");
    await t.press(ENTER);
    expect(t.done).toEqual(["home"]);
  });
});

describe("checking the tools", () => {
  const held = () => {
    const gate: { release?: () => void } = {};
    const detect = () =>
      new Promise<ReturnType<typeof tool>[]>((resolve) => {
        gate.release = () => resolve([tool("claude"), tool("codex")]);
      });
    return { gate, detect };
  };

  it("the welcome and the list work before the tools are known", async () => {
    const { gate, detect } = held();
    const t = start({ tools: [tool("claude")], chosen: [], detect });
    await t.look("Let's set it up");
    await t.press(ENTER);
    await t.look("Which AI tools do");
    expect(t.frame()).toContain("[ ] Codex");
    await t.press(" ");
    await t.look("[x] Claude Code");
    gate.release?.();
  });

  it("Next before they are known shows a spinner, then goes on by itself", async () => {
    const { gate, detect } = held();
    const t = start({ tools: [tool("claude")], chosen: [], detect });
    await t.look("Let's set it up");
    await t.press(ENTER);
    await t.look("Which AI tools do");
    await t.press(" ");
    await next(t);
    await t.look("Checking your tools…");
    expect(t.frame()).not.toContain("[x]");
    gate.release?.();
    await t.see("Setting things up");
    await through(t);
    expect(t.deps.calls).toEqual(["connect:claude", "saveChoice:claude"]);
  });

  it("esc while checking goes back to the list, and the answer then changes nothing", async () => {
    const { gate, detect } = held();
    const t = start({ tools: [tool("claude")], chosen: [], detect });
    await t.look("Let's set it up");
    await t.press(ENTER);
    await t.look("Which AI tools do");
    await t.press(" ");
    await next(t);
    await t.look("Checking your tools…");
    await t.press(ESC);
    await t.look("[x] Claude Code");
    gate.release?.();
    await flush();
    expect(t.frame()).toContain("Which AI tools do");
    expect(t.deps.calls).toEqual([]);
  });

  it("a late answer does not untick what the person ticked", async () => {
    const { gate, detect } = held();
    const t = start({ tools: [tool("claude"), tool("codex")], chosen: ["claude"], detect });
    await t.look("Let's set it up");
    await t.press(ENTER);
    await t.look("Which AI tools do");
    await t.press(DOWN);
    await t.press(" ");
    gate.release?.();
    await t.look("[x] Codex");
    expect(t.frame()).toContain("[ ] Claude Code");
  });
});

describe("clicks on the card", () => {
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

  it("Next and Skip answer a click", async () => {
    const hub = new MouseHub();
    const deps = fakeDeps({
      tools: [tool("claude"), tool("codex")],
      chosen: ["claude", "codex"],
      results: { "connect:codex": { ok: false, reason: "Couldn't connect Codex." } },
    });
    const r = renderAt(
      <MouseProvider value={hub}>
        <Kit colour={false}>
          <Onboarding deps={deps} start="tools" onDone={() => {}} />
        </Kit>
      </MouseProvider>,
      100,
      30,
    );
    mounted.push(r.unmount);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("[x] Codex"));
    const nextBtn = find(r.lastFrame(), "Next");
    await hubReady(hub, "click", nextBtn.x, nextBtn.y);
    hub.dispatch(press(nextBtn.x, nextBtn.y));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("What may background helpers do?"));
    r.stdin.write(ENTER);
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Try again"));
    const skip = find(r.lastFrame(), "Skip");
    await hubReady(hub, "click", skip.x, skip.y);
    hub.dispatch(press(skip.x, skip.y));
    await vi.waitFor(() => expect(r.lastFrame()).toContain("Continue"));
    expect(r.lastFrame()).toContain("skipped");
  });
});

describe("frames", () => {
  it("draws the welcome in ASCII", async () => {
    const t = start({}, "welcome", { ascii: true });
    await t.see("Let's set it up");
    const f = t.frame();
    expect(f).toContain("c ----*");
    expect(f).toContain("[ Let's set it up ]");
    expect(f).toContain("enter let's set it up");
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
    expect(tools).not.toMatch(/[●○›·]/);
    await next(t);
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
  it("leaves the welcome at once, before the tools are known", () => {
    expect(reduce(initialState("welcome"), { type: "begin" }).step).toBe("tools");
  });

  it("Next before the tools are known waits, then goes on by itself", () => {
    const first = reduce(reduce(initialState("tools"), { type: "pick", ids: ["claude"] }), {
      type: "submitTools",
    });
    expect(first.step).toBe("tools");
    expect(first.pendingSubmit).toBe(true);
    const next = reduce(first, {
      type: "loaded",
      tools: [tool("claude")],
      signedIn: false,
      chosen: ["codex"],
    });
    // Its own picks win over the saved ones, and it went on to the next step.
    expect(next.pendingSubmit).toBe(false);
    expect(next.picked).toEqual(["claude"]);
    expect(next.step).toBe("access");
  });

  it("Next with nothing picked asks for a pick, even before the tools are known", () => {
    const s = reduce(initialState("tools"), { type: "submitTools" });
    expect(s.pendingSubmit).toBe(false);
    expect(s.notice).toBe("Pick at least one.");
  });

  it("back while waiting for the tools stops the wait", () => {
    const waiting = reduce(reduce(initialState("tools"), { type: "pick", ids: ["claude"] }), {
      type: "submitTools",
    });
    expect(reduce(waiting, { type: "back" }).pendingSubmit).toBe(false);
  });

  it("ticks what was chosen before once the tools arrive, if nothing was touched", () => {
    const s = reduce(initialState("tools"), {
      type: "loaded",
      tools: [tool("claude"), tool("codex")],
      signedIn: false,
      chosen: ["codex"],
    });
    expect(s.picked).toEqual(["codex"]);
  });

  it("a picked tool that cannot be installed is asked about, then dropped", () => {
    const grok = tool("grok", { installed: false, installable: false });
    let s = reduce(initialState("tools"), {
      type: "loaded",
      tools: [tool("claude"), grok],
      signedIn: false,
      chosen: [],
    });
    s = reduce(s, { type: "pick", ids: ["claude", "grok"] });
    s = reduce(s, { type: "submitTools" });
    expect(s.step).toBe("question");
    expect(s.questions[0]).toMatchObject({
      kind: "missing",
      title: "Grok Build isn't installed",
    });
    s = reduce(s, { type: "answer", yes: true });
    expect(s.step).toBe("access");
    expect(s.dropped).toEqual(["grok"]);
  });

  it("back to the list keeps the picks and clears the run", () => {
    const base = reduce(initialState("tools"), {
      type: "loaded",
      tools: [tool("claude")],
      signedIn: false,
      chosen: ["claude"],
    });
    const s = reduce(
      reduce(reduce(base, { type: "submitTools" }), { type: "chooseAccess", access: "edit" }),
      { type: "backToTools" },
    );
    expect(s.step).toBe("tools");
    expect(s.picked).toEqual(["claude"]);
    expect(s.rows).toEqual([]);
  });

  it("nothing set up skips the sign-in", () => {
    let s = reduce(initialState("tools"), {
      type: "loaded",
      tools: [tool("claude")],
      signedIn: false,
      chosen: ["claude"],
    });
    s = reduce(reduce(s, { type: "submitTools" }), { type: "chooseAccess", access: "edit" });
    s = reduce(s, { type: "rowDone", cli: "claude", result: { ok: false, reason: "No." } });
    s = reduce(reduce(s, { type: "skip" }), { type: "continue" });
    expect(s.step).toBe("finish");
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

  it("a saved choice that lost a connected tool still ticks it, so adding one removes nothing", () => {
    // Codex is connected, the saved choice only has Claude: ticking Claude must not offer to remove Codex.
    const s = reduce(initialState("tools"), {
      type: "loaded",
      tools,
      signedIn: false,
      chosen: ["claude"],
    });
    expect(s.picked).toEqual(["claude", "codex"]);
    expect(removedTools(s)).toEqual([]);
  });
});

describe("layout", () => {
  const sizes = [
    { columns: 44, rows: 16 },
    { columns: 60, rows: 20 },
    { columns: 100, rows: 30 },
    { columns: 160, rows: 45 },
  ];
  for (const scene of scenes()) {
    for (const size of sizes) {
      it(`draws ${scene.id} at ${size.columns}x${size.rows}`, async () => {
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
        // The key bar is the last row, centred.
        expect(lines.at(-1)).toMatch(/\S/);
        // One card, min(72, columns - 4) wide, centred across the window.
        const top = lines.findIndex((l) => l.includes("╭"));
        expect(top).toBeGreaterThanOrEqual(0);
        const width = Math.min(scene.state.showDetails ? 110 : 72, size.columns - 4);
        const left = (lines[top] ?? "").indexOf("╭");
        expect(Math.abs(left - (size.columns - width) / 2)).toBeLessThanOrEqual(1);
        expect(cellWidth((lines[top] ?? "").trim())).toBe(width);
        // The header line sits right above the card when there is room; the dots below it.
        const roomy = size.rows >= 30;
        if (roomy) {
          expect(lines[top - 1]).toMatch(/c● conveno\s+step \d+ of \d+$/);
          expect(lines.join("\n")).toMatch(/[●◆○]( {2}[●◆○])+/);
          // Centred up and down: about as much above the group as below it.
          const first = lines.findIndex((l) => l.trim() !== "");
          const dots = lines.findIndex((l) => /^\s*[●◆○]( {2}[●◆○])+\s*$/.test(l));
          const card = lines.findIndex((l) => l.includes("╰"));
          if (dots === card + 2) {
            const below = size.rows - 1 - (dots + 1);
            expect(Math.abs(first - below)).toBeLessThanOrEqual(2);
          }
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
    expect(r.lastFrame()).toContain("Make the window a");
  });

  it("still draws the card at 44 columns", async () => {
    const scene = scenes().find((x) => x.id === "2-tools");
    if (!scene) throw new Error("no tools scene");
    const r = renderAt(
      <Kit colour={false}>
        <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
      </Kit>,
      44,
      18,
    );
    mounted.push(r.unmount);
    await flush();
    const f = r.lastFrame() ?? "";
    expect(f).toContain("╭─ Which AI tools do you use?");
    expect(f).toContain("step 2 of");
  });

  it("drops the dots, then the header, then shrinks the card, as rows run out", async () => {
    const scene = scenes().find((x) => x.id === "5-working-failed-short");
    if (!scene) throw new Error("no working scene");
    const draw = async (rows: number): Promise<string> => {
      const r = renderAt(
        <Kit colour={false}>
          <OnboardingView s={scene.state} dispatch={() => {}} signIn={() => {}} />
        </Kit>,
        80,
        rows,
      );
      mounted.push(r.unmount);
      await flush();
      return r.lastFrame() ?? "";
    };
    expect(await draw(20)).toMatch(/[●◆○] {2}[●◆○]/);
    const noDots = await draw(12);
    expect(noDots).not.toMatch(/[●◆○] {2}[●◆○]/);
    expect(noDots).toContain("c● conveno");
    const noHeader = await draw(10);
    expect(noHeader).not.toContain("c● conveno");
    expect(noHeader).toContain("╭─ Setting things up");
    // Too short even for the card: it takes the rows there are and the buttons are what is cut.
    const small = await draw(6);
    expect(small.split("\n").length).toBeLessThanOrEqual(6);
    expect(small).toContain("╭─ Setting things up");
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
