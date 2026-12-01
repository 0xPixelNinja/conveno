import { Text, useInput } from "ink";
import { render } from "ink-testing-library";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testCtx } from "../test-utils.js";
import { App } from "./App.js";
import type { ScreenProps, Store } from "./contract.js";
import { createStore } from "./store.js";
import { fakeClient, message, session, ticket } from "./test-helpers.js";
import { makeUiTheme, TextBox } from "./ui.js";

// The real screens are other files' business. These stand in: each one shows its name, and the
// Sessions one has a text box switch (`t`) and a command of its own.
vi.mock("./screens/index.js", async () => {
  const mk = (name: string) =>
    function TestScreen(p: ScreenProps) {
      const [typing, setTyping] = useState(false);
      const [ran, setRan] = useState(0);
      useEffect(() => {
        p.setKeys([{ key: "t", label: "type" }]);
        p.setCommands(
          name === "sessions"
            ? [{ id: "ping", label: "Ping the workers", key: "p", run: () => setRan((n) => n + 1) }]
            : [],
        );
      }, [p.setKeys, p.setCommands]);
      const [text, setText] = useState("");
      useInput(
        (input, key) => {
          if (typing && key.escape) {
            setTyping(false);
            p.setTyping(false);
          } else if (!typing && input === "c") {
            p.claimKeys(["3"]);
          } else if (!typing && input === "t") {
            setTyping(true);
            p.setTyping(true);
          }
        },
        { isActive: p.active },
      );
      return (
        <Text>
          screen:{name} layout:{p.layout} rows:{p.rows} {typing ? "TYPING" : ""} ran:{ran}
          {typing ? (
            <TextBox value={text} onChange={setText} onSubmit={() => undefined} focus />
          ) : null}
        </Text>
      );
    };
  return {
    SCREEN_COMPONENTS: {
      sessions: mk("sessions"),
      you: mk("you"),
      new: mk("new"),
      devices: mk("devices"),
      setup: mk("setup"),
    },
  };
});

const stores: Store[] = [];
afterEach(async () => {
  for (const s of stores.splice(0)) await s.close();
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Type like a person: one key at a time. */
async function type(stdin: { write(s: string): void }, text: string): Promise<void> {
  for (const ch of text) {
    stdin.write(ch);
    await tick(10);
  }
  await tick();
}

async function mount(
  data: Parameters<typeof fakeClient>[0] = {},
  size = { columns: 100, rows: 24 },
) {
  const client = fakeClient(data);
  const store = await createStore(await testCtx(), {
    connect: async () => client,
    skipExtras: true,
  });
  stores.push(store);
  const quit = vi.fn();
  const theme = makeUiTheme({ NO_COLOR: "1" }, { colourLevel: 0, unicode: true });
  const el = (s = size) => <App store={store} theme={theme} onQuit={quit} size={s} />;
  const r = render(el());
  await tick();
  return { ...r, client, store, quit, el };
}

describe("App", () => {
  it("starts on Sessions with the tabs and key bar", async () => {
    const { lastFrame } = await mount({ sessions: [session(1), session(2)] });
    const f = lastFrame() ?? "";
    expect(f).toContain("conveno");
    expect(f).toContain("2 sessions running");
    expect(f).toContain("1 Sessions");
    expect(f).toContain("5 Setup");
    expect(f).toContain("screen:sessions");
    expect(f).toContain("t type");
    expect(f).toContain("? all keys");
  });

  it("switches screens with 1 to 5", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("4");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:devices");
    });
    stdin.write("2");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:you");
    });
    stdin.write("1");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:sessions");
    });
  });

  it("counts what needs you, in the top bar and on the You tab", async () => {
    const { lastFrame, client } = await mount({
      tickets: [ticket(1), ticket(2, { kind: "permission" })],
    });
    expect(lastFrame()).toContain("● 2 need you");
    expect(lastFrame()).toContain("2 You (2)");
    client.emit({
      event: "ticket.answered",
      data: { ticket: ticket(1, { status: "answered", answer: "x", answeredBy: "human" }) },
    });
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("● 1 need you");
    });
  });

  it("shows unread messages on the You tab until they are marked read", async () => {
    const { lastFrame, client, store } = await mount();
    expect(lastFrame()).not.toContain("You (");
    client.emit({ event: "message.received", data: { message: message(1) } });
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("2 You (1)");
    });
    // Looking at the tab is not reading: only the daemon's count moves the badge.
    await store.actions.markRead([message(1).id]);
    await vi.waitFor(() => {
      expect(lastFrame()).not.toContain("You (");
    });
  });

  it("skips only the keys a screen claims", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("c");
    await tick();
    stdin.write("3");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:sessions");
    });
    stdin.write("4");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:devices");
    });
  });

  it("Ctrl+C clears unsent text first, then quits", async () => {
    const { lastFrame, stdin, quit } = await mount();
    stdin.write("t");
    await tick();
    stdin.write("hi");
    await tick();
    stdin.write("\x03");
    await vi.waitFor(() => {
      expect(quit).not.toHaveBeenCalled();
    });
    expect(lastFrame()).toContain("Press Ctrl+C again to quit");
    stdin.write("\x03");
    await vi.waitFor(() => {
      expect(quit).toHaveBeenCalled();
    });
  });

  it("opens the palette, filters it and runs a command", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("/");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("Go to Devices");
    });
    expect(lastFrame()).toContain("Ping the workers");
    await type(stdin, "dev");
    const f = lastFrame() ?? "";
    expect(f).toContain("Go to Devices");
    expect(f).not.toContain("Go to Setup");
    stdin.write("\r");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:devices");
    });
  });

  it("runs a command the screen added to the palette", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("\u000b"); // Ctrl+K
    await tick();
    await type(stdin, "ping");
    stdin.write("\r");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("ran:1");
    });
  });

  it("moves with the arrow keys and closes with Esc", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("/");
    await tick();
    await type(stdin, "go to");
    stdin.write("\u001b[B");
    await tick();
    stdin.write("\r");
    await tick();
    // The second "Go to" row is You (Sessions is first).
    expect(lastFrame()).toContain("screen:you");
    stdin.write("/");
    await tick();
    stdin.write("\u001b");
    await tick(60);
    expect(lastFrame()).not.toContain("Type to find");
  });

  it("shows the help overlay with the screen's keys", async () => {
    const { lastFrame, stdin } = await mount();
    stdin.write("?");
    await tick();
    const f = lastFrame() ?? "";
    expect(f).toContain("EVERYWHERE");
    expect(f).toContain("SESSIONS");
    expect(f).toContain("type");
    stdin.write("?");
    await vi.waitFor(() => {
      expect(lastFrame()).not.toContain("EVERYWHERE");
    });
  });

  it("does not take global keys while a screen is typing", async () => {
    const { lastFrame, stdin, quit } = await mount();
    stdin.write("t");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("TYPING");
    });
    stdin.write("3");
    stdin.write("q");
    stdin.write("/");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:sessions");
    });
    expect(lastFrame()).not.toContain("Type to find");
    expect(quit).not.toHaveBeenCalled();
    // Esc ends typing, and the keys work again.
    stdin.write("\u001b");
    await tick(60);
    stdin.write("3");
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("screen:new");
    });
  });

  it("quits on q and on Ctrl+C", async () => {
    const a = await mount();
    a.stdin.write("q");
    await vi.waitFor(() => {
      expect(a.quit).toHaveBeenCalledTimes(1);
    });
    const b = await mount();
    b.stdin.write("\u0003");
    await vi.waitFor(() => {
      expect(b.quit).toHaveBeenCalledTimes(1);
    });
  });

  it("asks for a wider window when it is tiny, and follows a resize", async () => {
    const { lastFrame, rerender, el } = await mount({}, { columns: 50, rows: 20 });
    expect(lastFrame()).toContain("Make the window a bit wider");
    expect(lastFrame()).not.toContain("1 Sessions");
    rerender(el({ columns: 100, rows: 20 }));
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("1 Sessions");
    });
    expect(lastFrame()).toContain("layout:normal");
    rerender(el({ columns: 130, rows: 20 }));
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("layout:wide");
    });
    rerender(el({ columns: 70, rows: 20 }));
    await vi.waitFor(() => {
      expect(lastFrame()).toContain("layout:narrow");
    });
  });

  it("gives the screen the rows left after the bars", async () => {
    const { lastFrame } = await mount({}, { columns: 100, rows: 30 });
    expect(lastFrame()).toContain("rows:27");
  });

  it("starts on Setup when no CLI is set up yet, and stays on Sessions when one is", async () => {
    const stub = (status: "ready" | "not-set-up"): Store => {
      const state = {
        connection: "ready" as const,
        sessions: [],
        inbox: [],
        unread: 0,
        tickets: [],
        history: {},
        setup: { clis: [{ cli: "claude", label: "Claude Code", status }], health: [] },
      };
      return {
        getState: () => state,
        subscribe: () => () => undefined,
        actions: {} as Store["actions"],
        close: async () => undefined,
      };
    };
    const theme = makeUiTheme({ NO_COLOR: "1" }, { colourLevel: 0, unicode: true });
    const size = { columns: 100, rows: 24 };
    const fresh = render(<App store={stub("not-set-up")} theme={theme} size={size} />);
    await vi.waitFor(() => {
      expect(fresh.lastFrame()).toContain("screen:setup");
    });
    const done = render(<App store={stub("ready")} theme={theme} size={size} />);
    await vi.waitFor(() => {
      expect(done.lastFrame()).toContain("screen:sessions");
    });
  });

  it("says when the daemon is down", async () => {
    const store = await createStore(await testCtx(), {
      connect: async () => {
        throw new Error("no daemon");
      },
      skipExtras: true,
      backoffMs: [5_000],
    });
    stores.push(store);
    const theme = makeUiTheme({ NO_COLOR: "1" }, { colourLevel: 0, unicode: true });
    const r = render(<App store={store} theme={theme} size={{ columns: 100, rows: 24 }} />);
    await vi.waitFor(() => {
      expect(r.lastFrame()).toContain("Can't reach the background service");
    });
  });
});
