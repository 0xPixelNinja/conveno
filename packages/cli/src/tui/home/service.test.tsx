import { render } from "ink-testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppState } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { DialogProvider } from "../kit/index.js";
import { flush, pressUntil } from "../test-helpers.js";
import type { HomeDeps } from "./deps.js";
import { fakeStore } from "./fixtures.js";
import { ServiceScreen } from "./service.js";
import { uptimeText } from "./util.js";

const ESC = "\x1b";
const NOW = Date.parse("2026-12-14T12:00:00.000Z");
const running: Partial<AppState> = {
  connection: "ready",
  service: { version: "0.2.1", startedAt: "2026-12-14T09:55:00.000Z" },
};

const mounted: { unmount(): void }[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) m.unmount();
});

function mount(
  state: Partial<AppState> = running,
  over: Partial<
    Pick<HomeDeps, "stopService" | "startService" | "restartService" | "loginStart">
  > = {},
) {
  const log: string[] = [];
  const store = fakeStore(state, {}, () => NOW);
  // The real store goes to `stopped` when paused and `ready` when resumed.
  store.actions.pauseService = async () => {
    log.push("pause");
    store.set({
      connection: "stopped",
      service: { ...store.getState().service, heldStopped: true },
    });
  };
  store.actions.resumeService = async () => {
    log.push("resume");
    store.set({
      connection: "ready",
      service: { version: "0.2.1", startedAt: "2026-12-14T12:00:00.000Z" },
    });
  };
  const deps = {
    stopService: vi.fn(async () => void log.push("stop")),
    startService: vi.fn(async () => void log.push("start")),
    restartService: vi.fn(async () => void log.push("restart")),
    loginStart: vi.fn(async () => true),
    ...over,
  };
  const onBack = vi.fn();
  const r = render(
    <Kit>
      <DialogProvider>
        <ServiceScreen store={store} deps={deps} onBack={onBack} />
      </DialogProvider>
    </Kit>,
  );
  mounted.push(r);
  const frame = (): string => r.lastFrame() ?? "";
  return {
    r,
    store,
    deps,
    log,
    onBack,
    frame,
    press: (k: string, c: () => void) => pressUntil(r.stdin, k, c),
  };
}

describe("uptimeText", () => {
  it("says how long in two units at most", () => {
    const min = 60_000;
    expect(uptimeText(10_000)).toBe("less than a minute");
    expect(uptimeText(min)).toBe("1 minute");
    expect(uptimeText(125 * min)).toBe("2 hours 5 minutes");
    expect(uptimeText(120 * min)).toBe("2 hours");
    expect(uptimeText((3 * 1440 + 4 * 60 + 9) * min)).toBe("3 days 4 hours");
    expect(uptimeText(-5)).toBe("less than a minute");
  });
});

describe("the background service screen", () => {
  it("says a stop is kept when it asks", async () => {
    const m = mount();
    await flush();
    await m.press("s", () => expect(m.frame()).toContain("Stop Conveno?"));
    expect(m.frame().replace(/\s+/g, " ")).toContain("until you start it or log in again.");
  });

  it("shows it running, with version, uptime and login start", async () => {
    const m = mount();
    await flush();
    const f = m.frame();
    expect(f).toContain("Conveno is running.");
    expect(f).toMatch(/Version\s+0\.2\.1/);
    expect(f).toMatch(/Running for\s+2 hours 5 minutes/);
    expect(f).toMatch(/Starts at login\s+yes/);
    expect(f).toContain("r restart");
    expect(f).toContain("s stop");
  });

  it("says unknown for an older daemon that does not report when it started", async () => {
    const m = mount({ connection: "ready", service: { version: "0.1.9" } });
    await flush();
    expect(m.frame()).toMatch(/Running for\s+unknown/);
  });

  it("says when it does not start at login", async () => {
    const m = mount(running, { loginStart: async () => false });
    await flush();
    expect(m.frame()).toMatch(/Starts at login\s+no/);
  });

  it("restarts: lets go, restarts, connects again", async () => {
    const m = mount();
    await flush();
    await m.press("r", () => expect(m.log).toEqual(["pause", "restart", "resume"]));
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno restarted."));
    expect(m.frame()).toContain("Conveno is running.");
  });

  it("asks before it stops, and keeps it running on no", async () => {
    const m = mount();
    await flush();
    await m.press("s", () => expect(m.frame()).toContain("Stop Conveno?"));
    expect(m.frame().replace(/\s+/g, " ")).toContain(
      "Your AI tools can't reach each other until Conveno starts again.",
    );
    await m.press(ESC, () => expect(m.frame()).toContain("Conveno is running."));
    expect(m.log).toEqual([]);
  });

  it("stops on yes, and stays stopped: nothing connects until Start", async () => {
    const m = mount();
    await flush();
    await m.press("s", () => expect(m.frame()).toContain("Stop Conveno?"));
    await m.press("y", () => expect(m.log).toEqual(["pause", "stop"]));
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno is stopped."));
    // Stop never reconnected, and the screen now offers Start only.
    expect(m.log).not.toContain("resume");
    expect(m.frame()).toContain("enter start");
    expect(m.frame()).not.toContain("r restart");
    expect(m.store.getState().service?.heldStopped).toBe(true);
    await flush(4);
    expect(m.log).toEqual(["pause", "stop"]);
  });

  it("starts it again from stopped", async () => {
    const m = mount({ connection: "stopped", service: { heldStopped: true } });
    await flush();
    expect(m.frame()).toContain("Conveno is stopped.");
    await m.press("\r", () => expect(m.log).toEqual(["start", "resume"]));
    await vi.waitFor(() => expect(m.frame()).toContain("Conveno started."));
    expect(m.frame()).toContain("Conveno is running.");
  });

  it("says why a stop failed, connects to the service again, and tries again on enter", async () => {
    let fails = true;
    const m = mount(running, {
      stopService: async () => {
        if (fails) throw new Error("Conveno wouldn't stop. Close your AI tools and try again.");
      },
    });
    await flush();
    await m.press("s", () => expect(m.frame()).toContain("Stop Conveno?"));
    await m.press("y", () => expect(m.frame()).toContain("Couldn't stop Conveno."));
    expect(m.frame()).toContain("Conveno wouldn't stop.");
    expect(m.log).toEqual(["pause", "resume"]);
    fails = false;
    await m.press("\r", () => expect(m.frame()).toContain("Conveno stopped."));
  });

  it("goes back on esc", async () => {
    const m = mount();
    await flush();
    await m.press(ESC, () => expect(m.onBack).toHaveBeenCalled());
  });
});

describe("the screen opened to restart", () => {
  const open = (state: Partial<AppState>) => {
    const restartService = vi.fn(async () => undefined);
    const store = fakeStore(state, {}, () => NOW);
    const r = render(
      <Kit>
        <DialogProvider>
          <ServiceScreen
            store={store}
            deps={{
              restartService,
              stopService: async () => undefined,
              startService: async () => undefined,
              loginStart: async () => true,
            }}
            onBack={() => undefined}
            restart
          />
        </DialogProvider>
      </Kit>,
    );
    mounted.push(r);
    return { r, restartService };
  };

  it("restarts once and says so", async () => {
    const m = open(running);
    await vi.waitFor(() => expect(m.r.lastFrame()).toContain("Conveno restarted."));
    expect(m.restartService).toHaveBeenCalledTimes(1);
  });

  it("leaves a stopped Conveno stopped, and offers Start", async () => {
    const m = open({ connection: "stopped", service: { heldStopped: true } });
    await flush(5);
    expect(m.r.lastFrame()).toContain("Conveno is stopped.");
    expect(m.restartService).not.toHaveBeenCalled();
  });
});
