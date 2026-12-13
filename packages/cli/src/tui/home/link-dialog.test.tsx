import type { LinkRequest } from "@conveno/protocol";
import { render } from "ink-testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppActions, AppState } from "../contract.js";
import { Kit } from "../kit/harness.js";
import { DialogProvider } from "../kit/index.js";
import { LINK_TEXT } from "../pair.js";
import { flush } from "../test-helpers.js";
import { fakeRequest, fakeStore } from "./fixtures.js";
import { DONE_CLOSE_MS, GUARD_MS, LinkPrompt } from "./link-dialog.js";

const ESC = "\x1b";
const LEFT = "\x1b[D";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
const mounted: Array<() => void> = [];
afterEach(() => {
  for (const u of mounted.splice(0)) u();
  vi.useRealTimers();
});

function mount(state: Partial<AppState>, actions: Partial<AppActions> = {}) {
  const store = fakeStore(state, actions);
  const r = render(
    <Kit>
      <DialogProvider>
        <LinkPrompt store={store} />
      </DialogProvider>
    </Kit>,
  );
  const frame = (): string => (r.lastFrame() ?? "").replace(/[│╭╮╰╯─]/g, " ").replace(/\s+/g, " ");
  /** Let the guard pass, then settle. */
  const ready = async (): Promise<void> => {
    await flush();
    await vi.advanceTimersByTimeAsync(GUARD_MS + 50);
    await flush();
  };
  // Keys are split on a short timer, so the clock moves a little after each one.
  const press = async (key: string): Promise<void> => {
    r.stdin.write(key);
    await vi.advanceTimersByTimeAsync(60);
    await flush();
  };
  const settle = async (): Promise<void> => {
    await flush();
  };
  r.unmount = (
    (u) => () =>
      u()
  )(r.unmount);
  return { r, store, frame, ready, press, settle };
}

const request = (over: Partial<LinkRequest> = {}) => fakeRequest("r1", over);

describe("a new computer asks to link", () => {
  it("opens over whatever is on screen, with the name and system", async () => {
    const m = mount({ requests: [request()] });
    await m.settle();
    expect(m.frame()).toContain("Dev-PC (Windows)");
    expect(m.frame()).toContain("[ Not me ]");
  });

  it("opens nothing for a request that is already over", async () => {
    const m = mount({ requests: [request({ state: "failed", reason: "cancelled" })] });
    await m.settle();
    expect(m.frame()).toBe("");
  });

  it("ignores keys for a moment, so an Enter meant for the screen below does nothing", async () => {
    const answerRequest = vi.fn(async () => request({ state: "failed" }));
    const m = mount({ requests: [request()] }, { answerRequest });
    await m.settle();
    await m.press(LEFT);
    await m.press("\r");
    expect(answerRequest).not.toHaveBeenCalled();
    expect(m.frame()).toContain("[ Not me ]");
  });

  it("answers Not me on enter once the guard has passed, and says it won't ask again", async () => {
    const answerRequest = vi.fn(async () => request({ state: "failed", reason: "declined" }));
    const m = mount({ requests: [request()] }, { answerRequest });
    await m.ready();
    await m.press("\r");
    expect(answerRequest).toHaveBeenCalledWith("r1", "notme");
    await m.settle();
    expect(m.frame()).toContain("Nothing got linked");
    expect(m.frame()).toContain("Dev-PC");
  });

  it("adds one line when several computers were refused lately", async () => {
    const answerRequest = vi.fn(async () =>
      request({ state: "failed", reason: "declined", warning: true }),
    );
    const m = mount({ requests: [request()] }, { answerRequest });
    await m.ready();
    await m.press("\r");
    await m.settle();
    expect(m.frame()).toContain("sign out everywhere on conveno.dev");
  });

  it("checks it only when the person moves to Yes, check it", async () => {
    const answerRequest = vi.fn(async () => request({ state: "checking" }));
    const m = mount({ requests: [request()] }, { answerRequest });
    await m.ready();
    await m.press(LEFT);
    expect(m.frame()).toContain("[ Yes, check it ]");
    await m.press("\r");
    expect(answerRequest).toHaveBeenCalledWith("r1", "check");
  });

  it("esc puts it off, and it does not open again until it changes", async () => {
    const m = mount({ requests: [request()] });
    await m.ready();
    await m.press(ESC);
    expect(m.frame()).toBe("");
    m.store.set({ requests: [request({ name: "Dev-PC" })] });
    await m.settle();
    expect(m.frame()).toBe("");
  });

  it("shows the number once it is known, with No in front, and answers it", async () => {
    const answerRequest = vi.fn(async () => request({ state: "waiting_peer" }));
    const m = mount(
      { requests: [request({ state: "confirm", sas: "4821 0937" })] },
      { answerRequest },
    );
    await m.ready();
    expect(m.frame()).toContain("4821 0937");
    expect(m.frame()).toContain("[ No ]");
    await m.press(LEFT);
    await m.press("\r");
    expect(answerRequest).toHaveBeenCalledWith("r1", "yes");
  });

  it("esc on the number means no", async () => {
    const answerRequest = vi.fn(async () => request({ state: "failed" }));
    const m = mount(
      { requests: [request({ state: "confirm", sas: "4821 0937" })] },
      { answerRequest },
    );
    await m.ready();
    await m.press(ESC);
    expect(answerRequest).toHaveBeenCalledWith("r1", "no");
  });

  it("waits for the other side after a yes", async () => {
    const m = mount({ requests: [request({ state: "waiting_peer", sas: "4821 0937" })] });
    await m.ready();
    expect(m.frame()).toContain("Waiting for Dev-PC to say yes");
  });

  it("says it is linked, and closes by itself", async () => {
    const m = mount({ requests: [request({ state: "confirm", sas: "4821 0937" })] });
    await m.ready();
    m.store.set({ requests: [request({ state: "done" })] });
    await m.settle();
    expect(m.frame()).toContain("Dev-PC is linked.");
    await vi.advanceTimersByTimeAsync(DONE_CLOSE_MS + 50);
    await m.settle();
    expect(m.frame()).toBe("");
  });

  it("says another computer is checking it, and closes on OK", async () => {
    const m = mount({ requests: [request()] });
    await m.ready();
    m.store.set({ requests: [request({ state: "taken" })] });
    await m.settle();
    expect(m.frame()).toContain("being checked on another computer");
    await m.press("\r");
    expect(m.frame()).toBe("");
  });

  it("says the new computer stopped, when it did", async () => {
    const m = mount({ requests: [request()] });
    await m.ready();
    m.store.set({ requests: [request({ state: "failed", reason: "cancelled" })] });
    await m.settle();
    expect(m.frame()).toContain("Dev-PC stopped linking.");
  });

  it("makes way for a new request when the computer asks again after it stopped", async () => {
    const m = mount({ requests: [request()] });
    await m.ready();
    m.store.set({ requests: [request({ state: "failed", reason: "cancelled" })] });
    await m.settle();
    m.store.set({
      requests: [
        request({ state: "failed", reason: "cancelled" }),
        fakeRequest("r2", { name: "Dev-PC" }),
      ],
    });
    await m.settle();
    await m.ready();
    expect(m.frame()).not.toContain("stopped linking");
    expect(m.frame()).toContain("Not me");
  });

  it("shows the plan's limit instead of the buttons", async () => {
    const m = mount({ requests: [request({ reason: "device_limit" })] });
    await m.settle();
    expect(m.frame()).toContain(LINK_TEXT.limit);
    expect(m.frame()).not.toContain("Not me");
  });

  it("closes without a word when the request goes before anyone answered", async () => {
    const m = mount({ requests: [request()] });
    await m.ready();
    m.store.set({ requests: [] });
    await m.settle();
    expect(m.frame()).toBe("");
  });

  it("opens the next request after the first one closes", async () => {
    const second = fakeRequest("r2", { name: "Studio" });
    const m = mount({ requests: [request(), second] });
    await m.ready();
    expect(m.frame()).toContain("Dev-PC");
    expect(m.frame()).not.toContain("Studio");
    await m.press(ESC);
    await m.settle();
    expect(m.frame()).toContain("Studio");
  });
});

describe("a computer linked from the web", () => {
  const device = (over: Record<string, unknown> = {}) => ({
    deviceId: "id-dev",
    name: "Dev-PC",
    fingerprint: "ab:cd",
    self: false,
    online: true,
    sessions: 0,
    via: "web",
    held: true,
    addedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    ...over,
  });
  const state = (d = device()): Partial<AppState> => ({
    devices: {
      devices: [
        {
          deviceId: "id-me",
          name: "me",
          fingerprint: "ab:cd",
          self: true,
          online: true,
          sessions: 0,
        },
        d,
      ],
      revoked: [],
      approvers: [],
    } as never,
  });

  it("says so, with Keep it in front, and keeps it on enter", async () => {
    const keepDevice = vi.fn(async () => undefined);
    const m = mount(state(), { keepDevice });
    await m.settle();
    expect(m.frame()).toContain("Dev-PC was linked from the web 5 minutes ago.");
    expect(m.frame()).toContain("[ Keep it ]");
    await m.press("\r");
    expect(keepDevice).toHaveBeenCalledWith("id-dev");
  });

  it("Remove it asks first, then removes", async () => {
    const revokeDevice = vi.fn(async () => undefined);
    const m = mount(state(), { revokeDevice });
    await m.settle();
    await m.press("\x1b[C");
    await m.press("\r");
    expect(m.frame()).toContain("Remove Dev-PC?");
    expect(revokeDevice).not.toHaveBeenCalled();
    await m.press("y");
    expect(revokeDevice).toHaveBeenCalledWith("id-dev");
  });

  it("Later puts it off", async () => {
    const keepDevice = vi.fn(async () => undefined);
    const m = mount(state(), { keepDevice });
    await m.settle();
    await m.press(ESC);
    expect(m.frame()).toBe("");
    expect(keepDevice).not.toHaveBeenCalled();
  });

  it("shows nothing for a computer that is no longer on hold", async () => {
    const m = mount(state(device({ held: false })));
    await m.settle();
    expect(m.frame()).toBe("");
  });
});
