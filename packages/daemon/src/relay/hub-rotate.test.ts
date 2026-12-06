// A connected device switches to a connection with a fresh access token before the old one
// expires, without a gap, and the relay closing the old socket is not a failure.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceId, RelayFrame } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectionEvents, ConnectionOptions } from "./connection.js";
import { type RelayHost, RelayHub, type RelayLink } from "./hub.js";
import { evaluateOnce, onDown } from "./hub-link.js";
import { testToken } from "./test-relay.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) f();
});

const host: RelayHost = {
  log: { path: "", error: () => {}, note: () => {} },
  localSessions: () => [],
  deliverLocal: () => undefined,
  notify: () => {},
};

class StubLink implements RelayLink {
  sent: RelayFrame[] = [];
  started = false;
  stopped = false;
  constructor(readonly o: ConnectionOptions) {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
  send(f: RelayFrame): boolean {
    if (this.stopped) return false;
    this.sent.push(f);
    return true;
  }
  get events(): ConnectionEvents {
    return this.o.events;
  }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "conveno-hub-rotate-"));
  const links: StubLink[] = [];
  let id: DeviceId | undefined;
  let stored = "";
  let n = 0;
  const mint = () => testToken({ sub: "u", plan: "pro", exp: 4e9 - n++, did: id });
  const asked: (number | undefined)[] = [];
  const hub = new RelayHub({
    dataDir: dir,
    platform: process.platform,
    host,
    accessToken: async (_r: boolean, did: DeviceId, minValidMs?: number) => {
      id = did;
      asked.push(minValidMs);
      if (!stored) stored = mint();
      return stored;
    },
    connect: (o) => {
      const l = new StubLink(o);
      links.push(l);
      return l;
    },
  });
  // Paired with one other computer.
  hub.chainState = {
    members: new Map([
      [hub.identity.deviceId, {}],
      ["other", {}],
    ]),
    revoked: new Set(),
  } as never;
  cleanup.push(() => {
    hub.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { hub, links, asked, renew: () => (stored = mint()) };
}

async function connected() {
  const t = setup();
  await evaluateOnce(t.hub);
  const first = t.links[0] as StubLink;
  first.events.ready([]);
  return { ...t, first };
}

describe("switching to a renewed access token", () => {
  it("opens a second connection and switches once it is ready, with no gap in sending", async () => {
    const { hub, links, first, renew } = await connected();
    expect(hub.linkReady).toBe(true);
    await evaluateOnce(hub);
    expect(links).toHaveLength(1); // same token: nothing to do
    renew();
    await evaluateOnce(hub);
    expect(links).toHaveLength(2);
    const second = links[1] as StubLink;
    expect(second.started).toBe(true);
    expect(second.o.token).not.toBe(first.o.token);
    // Until the new one is ready, the old one carries everything.
    expect(hub.link).toBe(first);
    expect(hub.link?.send({ t: "ack", id: "a" } as RelayFrame)).toBe(true);
    expect(hub.linkReady).toBe(true);
    second.events.ready(["d1" as DeviceId]);
    expect(hub.link).toBe(second);
    expect(first.stopped).toBe(true);
    expect(hub.linkReady).toBe(true);
    expect(hub.connState).toBe("connected");
    expect(hub.online.has("d1" as DeviceId)).toBe(true);
    expect(hub.link?.send({ t: "ack", id: "b" } as RelayFrame)).toBe(true);
    expect(second.sent).toHaveLength(1);
  });

  it("does not count the relay closing the old socket as a failure", async () => {
    const { hub, links, first, renew } = await connected();
    renew();
    await evaluateOnce(hub);
    const second = links[1] as StubLink;
    // The relay replaces the older socket of a device before it says ready on the new one.
    first.events.down("The relay closed the connection (1000 replaced).");
    expect(hub.retryTimer).toBeUndefined();
    expect(hub.failures).toBe(0);
    expect(hub.link).toBe(first);
    second.events.ready([]);
    expect(hub.link).toBe(second);
    expect(hub.linkReady).toBe(true);
    expect(hub.retryTimer).toBeUndefined();
    // Even a late close of the old socket changes nothing.
    first.events.down("late");
    expect(hub.linkReady).toBe(true);
    expect(hub.retryTimer).toBeUndefined();
  });

  it("treats a failed switch as an ordinary failure only if the old socket is gone too", async () => {
    const a = await connected();
    a.renew();
    await evaluateOnce(a.hub);
    (a.links[1] as StubLink).events.down("refused");
    expect(a.hub.link).toBe(a.first); // the old one still works
    expect(a.hub.linkReady).toBe(true);
    expect(a.hub.retryTimer).toBeUndefined();

    const b = await connected();
    b.renew();
    await evaluateOnce(b.hub);
    b.first.events.down("replaced");
    (b.links[1] as StubLink).events.down("refused");
    expect(b.hub.link).toBeUndefined();
    expect(b.hub.retryTimer).toBeDefined();
  });

  it("asks for a token that stays good for two minutes while connected", async () => {
    const { asked } = await connected();
    // The first connection has no link yet: the default.
    expect(asked[0]).toBeUndefined();
    const t = await connected();
    await evaluateOnce(t.hub);
    expect(t.asked.at(-1)).toBe(120_000);
  });

  it("ignores frames of a connection that was replaced", async () => {
    const { hub, links, first, renew } = await connected();
    renew();
    await evaluateOnce(hub);
    const second = links[1] as StubLink;
    second.events.ready([]);
    const before = hub.detail;
    first.events.frame({ t: "error", v: 1, code: "x", message: "late" } as RelayFrame);
    expect(hub.detail).toBe(before);
  });
});

describe("reconnecting", () => {
  it("retries a token_expired close at once and without counting a failure", async () => {
    const { hub } = await connected();
    const timers = vi.spyOn(globalThis, "setTimeout");
    hub.lastErrorCode = "token_expired";
    onDown(hub, "The relay closed the connection (4001 token expired).");
    expect(hub.failures).toBe(0);
    expect(timers.mock.calls.at(-1)?.[1]).toBe(0);
  });

  it("caps the wait at 15 seconds", async () => {
    const { hub } = await connected();
    const timers = vi.spyOn(globalThis, "setTimeout");
    for (let i = 0; i < 10; i++) {
      if (hub.retryTimer) clearTimeout(hub.retryTimer);
      hub.retryTimer = undefined;
      onDown(hub, "down");
    }
    expect(timers.mock.calls.at(-1)?.[1]).toBeLessThanOrEqual(15_000);
    expect(timers.mock.calls.at(-1)?.[1]).toBeGreaterThanOrEqual(7_500);
  });

  it("waits the cap after a real refusal, but not after a plain unauthorized", async () => {
    const { hub } = await connected();
    const timers = vi.spyOn(globalThis, "setTimeout");
    onDown(hub, "no", "unauthorized");
    expect(timers.mock.calls.at(-1)?.[1]).toBeLessThanOrEqual(1_000);
    clearTimeout(hub.retryTimer);
    hub.retryTimer = undefined;
    onDown(hub, "no", "device_key_mismatch");
    expect(timers.mock.calls.at(-1)?.[1]).toBeGreaterThanOrEqual(7_500);
  });
});
