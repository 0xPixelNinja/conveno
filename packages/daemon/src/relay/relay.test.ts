import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { AccountError } from "@conveno/core";
import { OWNER_SESSION_ID, type Session } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { bodyOf, type Harness, type RawClient, register, startHarness } from "../test-utils.js";
import { limitText } from "./hub-account.js";
import { FakeRelay } from "./test-relay.js";

const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`;
/** A Pro login, bound to the device that asks for it. */
const pro = async (_refresh: boolean, did: string) =>
  jwt({ sub: "u1", plan: "pro", exp: 4_000_000_000, did });

async function until<T>(f: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  const end = Date.now() + 5_000;
  for (;;) {
    const v = await f();
    if (v !== undefined && v !== false) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const harnesses: Harness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.stop();
});

async function device(
  relay: FakeRelay,
  token: (refresh: boolean, did: string) => Promise<string | null> = pro,
  o: { name?: string; noWait?: boolean } = {},
) {
  // The name goes in the list when the computer first connects, so it is set before that.
  let open: () => void = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  const h = await startHarness({
    relay: {
      connect: relay.connect,
      accessToken: async (refresh, did) => {
        await gate;
        return token(refresh, did);
      },
      renewToken: async () => null,
      renewIntervalMs: 50,
      publishIntervalMs: 30,
      linkTimes: { resendMs: 25, webPollMs: 25 },
      systemNotify: () => {},
    },
  });
  harnesses.push(h);
  const c = await h.authed();
  if (o.name) await c.call("devices.rename", { name: o.name });
  open();
  // The first computer starts the list; the others are created after it.
  if (!o.noWait && relay.list === undefined) await until(() => relay.list, "the first list");
  return { h, c };
}

/** Link `fresh` through `old`, saying yes on both after the numbers match. */
async function pair(old: RawClient, fresh: RawClient) {
  const freshId = (await fresh.call("relay.status")).device.deviceId;
  const link = await fresh.call("devices.link", {});
  const request = await until(async () => {
    const { requests } = await old.call("devices.requests", {});
    return requests.find((r) => r.deviceId === freshId && r.state === "new");
  }, "the request");
  await old.call("devices.requestAnswer", { requestId: request.requestId, answer: "check" });
  const b = await until(async () => {
    const s = await fresh.call("devices.linkStatus", { linkId: link.linkId });
    return s.state === "confirm" ? s : undefined;
  }, "the number on the new computer");
  const a = await until(async () => {
    const { requests } = await old.call("devices.requests", {});
    return requests.find((r) => r.requestId === request.requestId && r.state === "confirm");
  }, "the number on the old computer");
  expect(a.sas).toMatch(/^\d{4} \d{4}$/);
  expect(b.sas).toBe(a.sas);
  await fresh.call("devices.linkAnswer", { linkId: link.linkId, accept: true });
  await old.call("devices.requestAnswer", { requestId: request.requestId, answer: "yes" });
  return {
    link,
    request,
    old: await until(async () => {
      const { requests } = await old.call("devices.requests", {});
      return requests.find((r) => r.requestId === request.requestId && r.state === "done");
    }, "done on the old computer"),
    fresh: await until(async () => {
      const s = await fresh.call("devices.linkStatus", { linkId: link.linkId });
      return s.state === "done" ? s : undefined;
    }, "done on the new computer"),
  };
}

/** A session on another device, listed as `<device>:<name>`. */
const remoteNamed = async (c: RawClient, name: string) =>
  until(async () => {
    const { sessions } = await c.call("session.list", {});
    return sessions.find((s: Session) => s.remote && s.name.endsWith(`:${name}`));
  }, `remote session ${name}`);

describe("relay status", () => {
  it("reports logged out without a login, and does not connect", async () => {
    const relay = new FakeRelay();
    const out = await device(relay, async () => null, { noWait: true });
    expect((await out.c.call("relay.status")).state).toBe("logged_out");
    expect(relay.links.size).toBe(0);
  });

  it("reports a signed-in computer outside the list as unpaired, whatever its plan", async () => {
    const relay = new FakeRelay();
    await device(relay);
    const free = await device(relay, async (_r, did) =>
      jwt({ sub: "u", plan: "free", exp: 4_000_000_000, did }),
    );
    const s = await until(async () => {
      const x = await free.c.call("relay.status");
      return x.state === "unpaired" ? x : undefined;
    }, "unpaired");
    expect(s.device.fingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){7}$/);
  });

  it("refuses to link when not logged in", async () => {
    const relay = new FakeRelay();
    const out = await device(relay, async () => null, { noWait: true });
    const r = await out.c.rpc("devices.link", {});
    expect(r.error?.message).toMatch(/conveno login/);
  });

  it("writes its keys once signed in, to a 0600 file, and only then", async () => {
    const relay = new FakeRelay();
    const out = await device(relay, async () => null, { noWait: true });
    expect(existsSync(join(out.h.dir, "device-key.json"))).toBe(false);
    const { h } = await device(relay);
    const key = join(h.dir, "device-key.json");
    expect(existsSync(key)).toBe(true);
    if (process.platform !== "win32") expect(statSync(key).mode & 0o777).toBe(0o600);
  });
});

/** A login on `plan`, bound to the device that asks for it. */
const login =
  (plan: string, extra: object = {}) =>
  async (_refresh: boolean, did: string) =>
    jwt({ sub: "u1", plan, exp: 4_000_000_000, did, ...extra });

describe("the free plan links two computers", { timeout: 30_000 }, () => {
  it("links two, tells a third the limit, and lets it in once the plan is Pro", async () => {
    const relay = new FakeRelay();
    let plan = "free";
    const token = async (_r: boolean, did: string) =>
      jwt({ sub: "u1", plan, exp: 4_000_000_000, did });
    const A = await device(relay, token);
    const B = await device(relay, token);
    const C = await device(relay, token);
    await pair(A.c, B.c);
    expect((await A.c.call("relay.status")).state).toBe("connected");

    // The third one is refused by the relay and says why.
    await until(async () => {
      const s = await C.c.call("relay.status");
      return s.state === "device_limit" ? s : undefined;
    }, "the relay turns it away");
    const failed = await C.c.call("devices.link", {});
    expect(failed.state).toBe("failed");
    expect(failed.reason).toBe("device_limit");
    expect(failed.error).toBe(limitText(2));

    // Upgrading shows in the next token: the third computer connects and links.
    plan = "pro";
    await until(
      async () => ((await C.c.call("relay.status")).state === "unpaired" ? true : undefined),
      "C connects",
    );
    const second = await pair(A.c, C.c);
    expect(second.fresh.peer).toBeDefined();
    expect((await C.c.call("relay.status")).state).toBe("connected");
  });

  it("pauses the least recently used computer when Pro ends, and brings it back with Pro", async () => {
    const relay = new FakeRelay();
    let plan = "pro";
    const token = async (_r: boolean, did: string) =>
      jwt({ sub: "u1", plan, exp: 4_000_000_000, did, ...(plan === "free" ? { mdv: 2 } : {}) });
    const A = await device(relay, token);
    const B = await device(relay, token);
    const C = await device(relay, token);
    await pair(A.c, B.c);
    await pair(A.c, C.c);
    // Everyone is connected; A connected first, so it is the least recently used.
    plan = "free";
    const idA = (await A.c.call("relay.status")).device.deviceId;
    relay.links.get(idA)?.kick("token_expired");
    const paused = await until(async () => {
      const s = await A.c.call("relay.status");
      return s.state === "device_limit" ? s : undefined;
    }, "A paused");
    expect(paused.detail).toContain(limitText(2));
    expect(paused.detail).toContain("Remove a computer or subscribe");
    // The list is untouched, and the other two keep working.
    expect((await A.c.call("devices.list")).devices).toHaveLength(3);
    expect((await B.c.call("relay.status")).state).toBe("connected");
    plan = "pro";
    await until(
      async () => ((await A.c.call("relay.status")).state === "connected" ? true : undefined),
      "A back",
    );
  });

  it("a token that names its own limit decides", async () => {
    const relay = new FakeRelay();
    const token = login("free", { mdv: 3 });
    const A = await device(relay, token);
    const B = await device(relay, token);
    const C = await device(relay, token);
    await pair(A.c, B.c);
    await pair(A.c, C.c);
    expect((await C.c.call("relay.status")).state).toBe("connected");
  });
});

// Each test pairs two daemons and walks a whole flow; slow CI runners need more than 5 seconds.
describe("two devices through the relay", { timeout: 30_000 }, () => {
  it("pair with matching SAS, see each other's sessions, and exchange messages", async () => {
    const relay = new FakeRelay();
    const A = await device(relay, pro, { name: "laptop" });
    const B = await device(relay, pro, { name: "desktop" });
    const linked = await pair(A.c, B.c);
    expect(linked.old.name).toBe("desktop");
    expect(linked.fresh.peer?.name).toBe("laptop");

    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api" })).session;

    const seenOnA = await remoteNamed(A.c, "api");
    expect(seenOnA.deviceName).toBe("desktop");
    expect(seenOnA.name).toBe("desktop:api");
    // A local alias, never the other device's id.
    expect(seenOnA.id).not.toBe(b1.id);
    const seenOnB = await remoteNamed(B.c, "web");
    expect(seenOnB.deviceName).toBe("laptop");
    expect(seenOnB.name).toBe("laptop:web");
    // A plain "api" is not the remote session: remote ones need their device prefix.
    const plain = await A.c.rpc("message.send", {
      sessionId: a1.id,
      to: "api",
      kind: "text",
      body: { text: "x" },
    });
    expect(plain.error).toBeDefined();

    const devices = await A.c.call("devices.list");
    expect(devices.devices.map((d) => d.name).sort()).toEqual(["desktop", "laptop"]);
    expect((await A.c.call("relay.status")).state).toBe("connected");

    const sent = await A.c.call("message.send", {
      sessionId: a1.id,
      to: "desktop:api",
      kind: "text",
      body: { text: "the secret plan" },
    });
    expect(sent.deliveredTo).toEqual({ id: seenOnA.id, name: "desktop:api" });
    const inbox = await until(async () => {
      const r = await B.c.call("message.inbox", { sessionId: b1.id });
      return r.messages.length > 0 ? r : undefined;
    }, "message on B");
    expect(inbox.messages[0]?.fromName).toBe("laptop:web");
    expect(inbox.messages[0]?.from).toBe(seenOnB.id);
    expect(bodyOf(inbox.messages[0]).text).toBe("the secret plan");

    // The reply goes back by the id the message came from.
    await B.c.call("message.send", {
      sessionId: b1.id,
      to: inbox.messages[0]?.from as string,
      kind: "text",
      body: { text: "ack" },
      replyTo: sent.message.id,
    });
    const back = await until(async () => {
      const r = await A.c.call("message.inbox", { sessionId: a1.id });
      return r.messages.length > 0 ? r : undefined;
    }, "reply on A");
    expect(back.messages[0]?.replyTo).toBe(sent.message.id);

    // Nothing the relay carried holds plaintext. The device list is the exception: the relay
    // stores and checks it, so it sees device names and public keys (SECURITY.md says so).
    const wire = relay.carried.filter((f) => !f.startsWith('{"t":"list"')).join("\n");
    // (Short names like "api" can occur in base64 by chance, so only long strings are checked.)
    for (const secret of ["the secret plan", '"api"', '"web"', "laptop", "desktop", '"cwd"']) {
      expect(wire).not.toContain(secret);
    }
  });

  it("a message from another device wakes an idle session like a local one", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api" })).session;
    const target = await remoteNamed(A.c, "api");
    // What a waker does: listen for message events of its session, then call turn.wake.
    const listener = await B.h.authed();
    await listener.call("events.subscribe", { sessionId: b1.id, topics: ["message.received"] });
    const wake = () => listener.call("turn.wake", { sessionId: b1.id, listenerId: "listener-one" });
    expect((await wake()).messages).toEqual([]);
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: target.name,
      kind: "text",
      body: { text: "build it" },
    });
    await listener.waitForEvents(1);
    const woke = await wake();
    expect(woke.messages.map((m) => bodyOf(m).text)).toEqual(["build it"]);
    expect(woke.messages[0]?.fromName).toBe((await remoteNamed(B.c, "web")).name);
    expect(woke.superseded).toBe(false);
    // Handed over: the session is busy and the message is not delivered again.
    const row = (await B.c.call("session.list", {})).sessions.find((s) => s.id === b1.id);
    expect(row?.status).toBe("busy");
    expect((await B.c.call("turn.end", { sessionId: b1.id })).messages).toEqual([]);
  });

  it("a busy session keeps a remote message for the end of its turn", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api" })).session;
    const target = await remoteNamed(A.c, "api");
    await B.c.call("turn.start", { sessionId: b1.id });
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: target.name,
      kind: "text",
      body: { text: "after your turn" },
    });
    await until(async () => {
      const r = (await B.c.call("session.list", {})).sessions.find((s) => s.id === b1.id);
      return r && (r.unreadCount ?? 0) > 0 ? r : undefined;
    }, "queued message on B");
    const woke = await B.c.call("turn.wake", { sessionId: b1.id, listenerId: "listener-one" });
    expect(woke.messages).toEqual([]);
    const end = await B.c.call("turn.end", { sessionId: b1.id });
    expect(end.messages.map((m) => bodyOf(m).text)).toEqual(["after your turn"]);
  });

  it("keeps hops across devices, so a cross-device ping-pong stops", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api" })).session;
    const toB = await remoteNamed(A.c, "api");
    const toA = await remoteNamed(B.c, "web");
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: toB.name,
      kind: "text",
      body: { text: "ping" },
    });
    // Each side wakes, then answers from inside the woken turn. Once the message has arrived, a
    // wake that brings nothing means the loop guard holds it.
    const turn = async (side: typeof A, self: Session, peer: Session) => {
      await until(async () => {
        const { sessions } = await side.c.call("session.list", {});
        return (sessions.find((s) => s.id === self.id)?.unreadCount ?? 0) > 0;
      }, "the message");
      const woke = await side.c.call("turn.wake", {
        sessionId: self.id,
        listenerId: "listener-one",
      });
      if (woke.messages.length === 0) return false;
      await side.c.call("message.send", {
        sessionId: self.id,
        to: peer.name,
        kind: "text",
        body: { text: "pong" },
      });
      await side.c.call("turn.end", { sessionId: self.id, allowContinue: false });
      return true;
    };
    let rounds = 0;
    for (; rounds < 20; rounds++) {
      if (!(await turn(B, b1, toA))) break;
      if (!(await turn(A, a1, toB))) break;
    }
    expect(rounds).toBeGreaterThan(0);
    expect(rounds).toBeLessThan(20);
    // The last message is still waiting: the loop guard held it, nothing was lost.
    const left =
      (await A.c.call("message.inbox", { sessionId: a1.id })).messages.length +
      (await B.c.call("message.inbox", { sessionId: b1.id })).messages.length;
    expect(left).toBeGreaterThan(0);
  });

  it("an owner message to a session on another device arrives framed as from the user", async () => {
    const relay = new FakeRelay();
    const A = await device(relay, pro, { name: "laptop" });
    const B = await device(relay);
    await pair(A.c, B.c);
    await register(A.c, { name: "web" });
    const b1 = (await register(B.c, { name: "api" })).session;
    const target = await remoteNamed(A.c, "api");
    const cli = await A.h.authed("cli");
    await cli.call("owner.send", { to: target.name, text: "from me" });
    const inbox = await until(async () => {
      const r = await B.c.call("message.inbox", { sessionId: b1.id });
      return r.messages.length > 0 ? r : undefined;
    }, "owner message on B");
    const m = inbox.messages[0];
    expect(m?.from).toBe(OWNER_SESSION_ID);
    expect(m?.fromName).toBe("laptop:you");
    expect(m?.fromCli).toBeUndefined();
    expect(bodyOf(m).text).toBe("from me");
  });

  it("bounces a message to a session that went away", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api", acp: true })).session;
    const target = await remoteNamed(A.c, "api");
    const bId = (await B.c.call("devices.list")).devices.find((d) => d.self)?.deviceId;
    // B's session leaves, and A misses the update: it still lists "api".
    let dropped = false;
    relay.tamper = (f) => {
      if (f.t !== "envelope" || f.fromDevice !== bId) return f;
      dropped = true;
      return null;
    };
    await B.c.call("session.unregister", { sessionId: b1.id });
    await until(() => dropped, "B's session update");
    relay.tamper = undefined;
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: target.name,
      kind: "text",
      body: { text: "anyone there?" },
    });
    const notice = await until(async () => {
      const r = await A.c.call("message.inbox", { sessionId: a1.id });
      return r.messages.find((m) => m.kind === "system");
    }, "bounce notice on A");
    expect(bodyOf(notice).event).toBe("message.bounced");
    expect(String(bodyOf(notice).detail)).toMatch(/offline/);
  });

  it("refuses tampered envelopes and keeps working", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    const a1 = (await register(A.c, { name: "web" })).session;
    const b1 = (await register(B.c, { name: "api" })).session;
    const target = await remoteNamed(A.c, "api");
    let flipped = 0;
    relay.tamper = (f) => {
      if (f.t !== "envelope" || flipped > 0) return f;
      flipped++;
      const sig = `${f.sig.startsWith("A") ? "B" : "A"}${f.sig.slice(1)}`;
      return { ...f, sig };
    };
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: target.name,
      kind: "text",
      body: { text: "first" },
    });
    await A.c.call("message.send", {
      sessionId: a1.id,
      to: target.name,
      kind: "text",
      body: { text: "second" },
    });
    const inbox = await until(async () => {
      const r = await B.c.call("message.inbox", { sessionId: b1.id, unreadOnly: false });
      return r.messages.length > 0 ? r : undefined;
    }, "message on B");
    await new Promise((r) => setTimeout(r, 100));
    const again = await B.c.call("message.inbox", { sessionId: b1.id, unreadOnly: false });
    expect([...inbox.messages, ...again.messages].map((m) => bodyOf(m).text)).toContain("second");
    expect(again.messages.map((m) => bodyOf(m).text)).not.toContain("first");
  });

  it("a third device paired by one is learned by the other through the signed list", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const C = await device(relay);
    await pair(A.c, B.c);
    await pair(A.c, C.c);
    await register(C.c, { name: "docs" });
    const onB = await remoteNamed(B.c, "docs");
    expect(onB.remote).toBe(true);
    await until(async () => {
      const l = await B.c.call("devices.list");
      return l.devices.length === 3 ? l : undefined;
    }, "B knows three devices");
  });

  it("the device list survives a daemon restart", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await pair(A.c, B.c);
    await B.h.restart();
    const c = await B.h.authed();
    await register(c, { name: "api" });
    await remoteNamed(A.c, "api");
    expect((await c.call("devices.list")).devices).toHaveLength(2);
  });

  it("revocation removes the device and its sessions on both sides", async () => {
    const relay = new FakeRelay();
    const A = await device(relay, pro, { name: "laptop" });
    const B = await device(relay, pro, { name: "desktop" });
    await pair(A.c, B.c);
    await register(B.c, { name: "api" });
    await remoteNamed(A.c, "api");
    const r = await A.c.call("devices.revoke", { device: "desktop" });
    expect(r.revoked.name).toBe("desktop");
    const list = await A.c.call("devices.list");
    expect(list.devices.map((d) => d.name)).toEqual(["laptop"]);
    expect(list.revoked.map((d) => d.name)).toEqual(["desktop"]);
    const { sessions } = await A.c.call("session.list", {});
    expect(sessions.some((s: Session) => s.remote)).toBe(false);
    await until(async () => {
      const s = await B.c.call("relay.status");
      return s.state === "revoked" ? s : undefined;
    }, "B sees its revocation");
    // The relay holds the revocation and refuses B from now on.
    const bId = list.revoked[0]?.deviceId as never;
    expect(relay.isRevoked(bId)).toBe(true);
    expect(relay.links.has(bId)).toBe(false);
  });

  it("a No on the number fails the link on both computers and adds nothing", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const freshId = (await B.c.call("relay.status")).device.deviceId;
    const link = await B.c.call("devices.link", {});
    const request = await until(async () => {
      const { requests } = await A.c.call("devices.requests", {});
      return requests.find((r) => r.deviceId === freshId && r.state === "new");
    }, "the request");
    await A.c.call("devices.requestAnswer", { requestId: request.requestId, answer: "check" });
    await until(async () => {
      const s = await B.c.call("devices.linkStatus", { linkId: link.linkId });
      return s.state === "confirm" ? s : undefined;
    }, "the number");
    const declined = await B.c.call("devices.linkAnswer", { linkId: link.linkId, accept: false });
    expect(declined.state).toBe("failed");
    await until(async () => {
      const { requests } = await A.c.call("devices.requests", {});
      return requests.find((r) => r.requestId === request.requestId && r.state === "failed");
    }, "the old computer sees the stop");
    expect((await A.c.call("devices.list")).devices).toHaveLength(1);
  });
});

describe("linking, from the QA run", () => {
  it("a removed computer is told so, starts over as a new one and links again", async () => {
    const relay = new FakeRelay();
    const A = await device(relay, pro, { name: "laptop" });
    const B = await device(relay, pro, { name: "desktop" });
    await pair(A.c, B.c);
    await A.c.call("devices.revoke", { device: "desktop" });
    const removed = await until(async () => {
      const s = await B.c.call("relay.status");
      return s.state === "revoked" ? s : undefined;
    }, "B knows it was removed");
    const oldId = removed.device.deviceId;
    // Joining as it is cannot work, and says why with a stable reason.
    const join = await B.c.rpc("devices.link", {});
    expect(join.error?.data).toMatchObject({ reason: "device_removed" });
    // Start over: a new id, since the old one stays revoked for good.
    const reset = await B.c.call("devices.reset", {});
    expect(reset).toEqual({ reset: true, newIdentity: true });
    const fresh = await B.c.call("relay.status");
    expect(fresh.device.deviceId).not.toBe(oldId);
    expect(fresh.state).not.toBe("revoked");
    // Now it is a new computer, so it takes a new name before it links.
    await B.c.call("devices.rename", { name: "desk2" });
    await pair(A.c, B.c);
    const list = await A.c.call("devices.list");
    expect(list.devices.map((d) => d.name).sort()).toEqual(["desk2", "laptop"]);
    expect(list.revoked.map((d) => d.deviceId)).toEqual([oldId]);
    expect(relay.isRevoked(oldId as never)).toBe(true);
  });

  it("a login the account server says is revoked marks the computer removed", async () => {
    const relay = new FakeRelay();
    const B = await device(
      relay,
      async (refresh, did) => {
        if (refresh) throw new AccountError("device_revoked", "This device was revoked.");
        return pro(refresh, did);
      },
      { noWait: true },
    );
    await until(
      async () => ((await B.c.call("relay.status")).state === "revoked" ? true : undefined),
      "revoked",
    );
    const r = await B.c.rpc("devices.link", {});
    expect(r.error?.data).toMatchObject({ reason: "device_removed" });
  });

  it("a linked computer renames itself and the other computers see the new name", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay, pro, { name: "desktop" });
    await pair(A.c, B.c);
    expect(await B.c.call("devices.rename", { name: "desk2" })).toEqual({ name: "desk2" });
    await until(async () => {
      const names = (await A.c.call("devices.list")).devices.map((d) => d.name);
      return names.includes("desk2") ? true : undefined;
    }, "A shows the new name");
    expect((await B.c.call("relay.status")).device.name).toBe("desk2");
  });

  it("stopping works while waiting, and the new computer hears when the old one says no", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const freshId = (await B.c.call("relay.status")).device.deviceId;
    // Nobody answered yet.
    const lone = await B.c.call("devices.link", {});
    const stopped = await B.c.call("devices.linkAnswer", { linkId: lone.linkId, accept: false });
    expect(stopped.state).toBe("failed");
    expect(stopped.reason).toBe("cancelled");
    // Stopping twice is fine.
    expect(
      (await B.c.call("devices.linkAnswer", { linkId: lone.linkId, accept: false })).state,
    ).toBe("failed");
    // The new computer said yes, then the old one says no: the new one hears it.
    const link = await B.c.call("devices.link", {});
    const request = await until(async () => {
      const { requests } = await A.c.call("devices.requests", {});
      return requests.find((r) => r.deviceId === freshId && r.state === "new");
    }, "the request");
    await A.c.call("devices.requestAnswer", { requestId: request.requestId, answer: "check" });
    await until(async () => {
      const s = await B.c.call("devices.linkStatus", { linkId: link.linkId });
      return s.state === "confirm" ? s : undefined;
    }, "the number");
    const waiting = await B.c.call("devices.linkAnswer", { linkId: link.linkId, accept: true });
    expect(waiting.state).toBe("waiting_peer");
    await A.c.call("devices.requestAnswer", { requestId: request.requestId, answer: "no" });
    const told = await until(async () => {
      const s = await B.c.call("devices.linkStatus", { linkId: link.linkId });
      return s.state === "failed" ? s : undefined;
    }, "the new computer hears the no");
    expect(told.reason).toBe("mismatch");
    expect((await B.c.call("devices.list")).devices).toHaveLength(1);
  });
});

describe("a computer whose person signed out", () => {
  const twoComputers = async () => {
    const relay = new FakeRelay();
    let signedIn = true;
    const A = await device(relay, async (r, did) => (signedIn ? pro(r, did) : null), {
      name: "alpha",
    });
    const B = await device(relay, pro, { name: "beta" });
    await pair(A.c, B.c);
    const seenFromB = async () => {
      const { devices } = await B.c.call("devices.list");
      return devices.find((d) => d.name === "alpha");
    };
    await until(async () => ((await seenFromB())?.online ? true : undefined), "alpha online");
    return {
      seenFromB,
      setSignedIn: (v: boolean) => {
        signedIn = v;
      },
    };
  };

  it("is marked signed out on the other computer, which keeps it in the list", async () => {
    const { seenFromB, setSignedIn } = await twoComputers();
    expect((await seenFromB())?.signedOut).toBeUndefined();
    setSignedIn(false);
    const d = await until(async () => {
      const x = await seenFromB();
      return x?.signedOut ? x : undefined;
    }, "alpha signed out");
    expect(d.online).toBe(false);
  });

  it("is no longer marked once it signs in and connects again", async () => {
    const { seenFromB, setSignedIn } = await twoComputers();
    setSignedIn(false);
    await until(async () => ((await seenFromB())?.signedOut ? true : undefined), "signed out");
    setSignedIn(true);
    await until(async () => {
      const x = await seenFromB();
      return x?.online && !x.signedOut ? true : undefined;
    }, "alpha back");
  });
});
