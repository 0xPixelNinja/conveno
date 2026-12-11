import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { AccountError } from "@conveno/core";
import { OWNER_SESSION_ID, type PairStatus, type Session } from "@conveno/protocol";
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
) {
  const h = await startHarness({
    relay: {
      connect: relay.connect,
      accessToken: token,
      renewToken: async () => null,
      renewIntervalMs: 50,
      pairResendMs: 25,
    },
  });
  harnesses.push(h);
  return { h, c: await h.authed() };
}

/** Pair `inviter` and `joiner` through the relay, confirming the SAS on both. */
async function pair(inviter: RawClient, joiner: RawClient) {
  const inv = await inviter.call("devices.pair", { role: "invite" });
  const join = await joiner.call("devices.pair", { role: "join" });
  const status = (c: RawClient, id: string) => c.call("devices.pairStatus", { pairingId: id });
  const a = await until(async () => {
    const s = await status(inviter, inv.pairingId);
    return s.state === "confirm" ? s : undefined;
  }, "inviter SAS");
  const b = await until(async () => {
    const s = await status(joiner, join.pairingId);
    return s.state === "confirm" ? s : undefined;
  }, "joiner SAS");
  expect(a.sas).toMatch(/^\d{4} \d{4}$/);
  expect(b.sas).toMatch(/^\d{4} \d{4}$/);
  // The owner types each device's code into the other one.
  await joiner.call("devices.pairConfirm", {
    pairingId: join.pairingId,
    accept: true,
    code: a.sas,
  });
  await inviter.call("devices.pairConfirm", {
    pairingId: inv.pairingId,
    accept: true,
    code: b.sas,
  });
  const done = (c: RawClient, id: string) =>
    until(async () => {
      const s = await status(c, id);
      return s.state === "done" ? s : undefined;
    }, "pairing done");
  return {
    inviter: await done(inviter, inv.pairingId),
    joiner: await done(joiner, join.pairingId),
  };
}

/** A session on another device, listed as `<device>:<name>`. */
const remoteNamed = async (c: RawClient, name: string) =>
  until(async () => {
    const { sessions } = await c.call("session.list", {});
    return sessions.find((s: Session) => s.remote && s.name.endsWith(`:${name}`));
  }, `remote session ${name}`);

describe("relay status", () => {
  it("reports logged out and unpaired, on any plan, without connecting", async () => {
    const relay = new FakeRelay();
    const out = await device(relay, async () => null);
    expect((await out.c.call("relay.status")).state).toBe("logged_out");
    const free = await device(relay, async () => jwt({ sub: "u", plan: "free", exp: 1 }));
    expect((await free.c.call("relay.status")).state).toBe("unpaired");
    const pro = await device(relay);
    const s = await pro.c.call("relay.status");
    expect(s.state).toBe("unpaired");
    expect(s.device.fingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){7}$/);
    expect(relay.links.size).toBe(0);
  });

  it("refuses to pair when not logged in", async () => {
    const relay = new FakeRelay();
    const out = await device(relay, async () => null);
    const r = await out.c.rpc("devices.pair", { role: "invite" });
    expect(r.error?.message).toMatch(/conveno login/);
  });

  it("writes its keys only when it pairs, to a 0600 file", async () => {
    const relay = new FakeRelay();
    const { h, c } = await device(relay);
    const key = join(h.dir, "device-key.json");
    // An unpaired daemon has no key file: nothing to protect yet.
    const before = (await c.call("relay.status")).device.deviceId;
    expect(existsSync(key)).toBe(false);
    await c.call("devices.pair", { role: "invite" });
    expect(existsSync(key)).toBe(true);
    // The id it showed is the one it keeps.
    expect((await c.call("relay.status")).device.deviceId).toBe(before);
    if (process.platform !== "win32") expect(statSync(key).mode & 0o777).toBe(0o600);
  });
});

/** A login on `plan`, bound to the device that asks for it. */
const login =
  (plan: string, extra: object = {}) =>
  async (_refresh: boolean, did: string) =>
    jwt({ sub: "u1", plan, exp: 4_000_000_000, did, ...extra });

describe("the free plan links two computers", { timeout: 30_000 }, () => {
  it("pairs two, tells a third the limit, and lets it in once the plan is Pro", async () => {
    const relay = new FakeRelay();
    let plan = "free";
    const token = async (_r: boolean, did: string) =>
      jwt({ sub: "u1", plan, exp: 4_000_000_000, did });
    const A = await device(relay, token);
    const B = await device(relay, token);
    const C = await device(relay, token);
    await pair(A.c, B.c);
    expect((await A.c.call("relay.status")).state).toBe("connected");

    // The inviter says so at once, before anything waits for the third computer.
    const early = await A.c.rpc("devices.pair", { role: "invite" });
    expect(early.error?.message).toBe(limitText(2));
    expect((early.error?.data as { reason?: string } | undefined)?.reason).toBe("device_limit");

    // The third one is refused by the relay and says why.
    const join = await C.c.call("devices.pair", { role: "join" });
    const failed = await until(async () => {
      const s = await C.c.call("devices.pairStatus", { pairingId: join.pairingId });
      return s.state === "failed" ? s : undefined;
    }, "pairing failed");
    expect(failed.error).toBe(limitText(2));

    // Upgrading shows in the next token: the inviter now starts, and the third computer joins.
    plan = "pro";
    const second = await pair(A.c, C.c);
    expect(second.joiner.peer).toBeDefined();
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
    const A = await device(relay);
    const B = await device(relay);
    await A.c.call("devices.rename", { name: "laptop" });
    await B.c.call("devices.rename", { name: "desktop" });
    const { inviter, joiner } = await pair(A.c, B.c);
    expect(inviter.peer?.name).toBe("desktop");
    expect(joiner.peer?.name).toBe("laptop");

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
    const A = await device(relay);
    const B = await device(relay);
    await A.c.call("devices.rename", { name: "laptop" });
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
    const A = await device(relay);
    const B = await device(relay);
    await A.c.call("devices.rename", { name: "laptop" });
    await B.c.call("devices.rename", { name: "desktop" });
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

  it("a wrong code is refused, and three fail the pairing on both devices", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const inv = await A.c.call("devices.pair", { role: "invite" });
    const join = await B.c.call("devices.pair", { role: "join" });
    const own = await until(async () => {
      const s = await B.c.call("devices.pairStatus", { pairingId: join.pairingId });
      return s.state === "confirm" ? s : undefined;
    }, "joiner code");
    const tryCode = (code: string): Promise<PairStatus> =>
      B.c.call("devices.pairConfirm", { pairingId: join.pairingId, accept: true, code });
    // Its own code is not the one to type here, and says so without using up a try.
    const first = await tryCode(own.sas as string);
    expect(first.state).toBe("confirm");
    expect(first.error).toBe(
      "That's the code this computer shows. Type the one the other computer shows.",
    );
    const second = await tryCode("0000 0000");
    expect(second.error).toBe(
      "That code doesn't match. Check both screens and try again. 2 tries left.",
    );
    expect((await tryCode("1111 1111")).error).toMatch(/1 try left\.$/);
    const last = await tryCode("y");
    expect(last.state).toBe("failed");
    // A typo is not an attack: no alarm, and "computer", not "device".
    expect(last.error).toBe(
      "That code didn't match three times, so linking stopped. Start again on both computers.",
    );
    const seen = await until(async () => {
      const s = await A.c.call("devices.pairStatus", { pairingId: inv.pairingId });
      return s.state === "failed" ? s : undefined;
    }, "inviter sees the abort");
    expect(seen.error).toBe(
      "The code didn't match on the other computer, so linking stopped. Start again on both computers.",
    );
    // Typing again after the end gets where it stands, not an internal state name.
    const after = await tryCode("1234 5678");
    expect(after.state).toBe("failed");
    expect(after.error).not.toMatch(/"failed"/);
  });

  it("a declined SAS fails the pairing on both devices", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const inv = await A.c.call("devices.pair", { role: "invite" });
    const join = await B.c.call("devices.pair", { role: "join" });
    await until(async () => {
      const s = await B.c.call("devices.pairStatus", { pairingId: join.pairingId });
      return s.state === "confirm" ? s : undefined;
    }, "joiner SAS");
    const declined: PairStatus = await B.c.call("devices.pairConfirm", {
      pairingId: join.pairingId,
      accept: false,
    });
    expect(declined.state).toBe("failed");
    const seen = await until(async () => {
      const s = await A.c.call("devices.pairStatus", { pairingId: inv.pairingId });
      return s.state === "failed" ? s : undefined;
    }, "inviter sees the abort");
    expect(seen.error).toBe("The other computer stopped linking.");
    expect((await A.c.call("devices.list")).devices).toHaveLength(1);
  });
});

describe("pairing, from the QA run", () => {
  it("a removed computer is told so, starts over as a new one and links again", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await A.c.call("devices.rename", { name: "laptop" });
    await B.c.call("devices.rename", { name: "desktop" });
    await pair(A.c, B.c);
    await A.c.call("devices.revoke", { device: "desktop" });
    const removed = await until(async () => {
      const s = await B.c.call("relay.status");
      return s.state === "revoked" ? s : undefined;
    }, "B knows it was removed");
    const oldId = removed.device.deviceId;
    // Joining as it is cannot work, and says why with a stable reason.
    const join = await B.c.rpc("devices.pair", { role: "join" });
    expect(join.error?.data).toMatchObject({ reason: "device_removed" });
    // Its name is in the signed list, so it cannot be renamed while it is in one.
    const rn = await B.c.rpc("devices.rename", { name: "desk2" });
    expect(rn.error?.data).toMatchObject({ reason: "name_locked" });
    // Start over: a new id, since the old one stays revoked for good.
    const reset = await B.c.call("devices.reset", {});
    expect(reset).toEqual({ reset: true, newIdentity: true });
    const fresh = await B.c.call("relay.status");
    expect(fresh.device.deviceId).not.toBe(oldId);
    expect(fresh.state).not.toBe("revoked");
    // Now it is a new computer, so it may take a new name before it links.
    await B.c.call("devices.rename", { name: "desk2" });
    await pair(A.c, B.c);
    const list = await A.c.call("devices.list");
    expect(list.devices.map((d) => d.name).sort()).toEqual(["desk2", "laptop"]);
    expect(list.revoked.map((d) => d.deviceId)).toEqual([oldId]);
    expect(relay.isRevoked(oldId as never)).toBe(true);
  });

  it("a login the account server says is revoked marks the computer removed", async () => {
    const relay = new FakeRelay();
    const B = await device(relay, async (refresh, did) => {
      if (refresh) throw new AccountError("device_revoked", "This device was revoked.");
      return pro(refresh, did);
    });
    const p = await B.c.call("devices.pair", { role: "join" });
    expect(p.state).toBe("failed");
    expect(p.error).toMatch(/^This computer was removed from your linked computers/);
    expect((await B.c.call("relay.status")).state).toBe("revoked");
  });

  it("a linked computer cannot be renamed: the other computers would never see it", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    await B.c.call("devices.rename", { name: "desktop" });
    await pair(A.c, B.c);
    const r = await B.c.rpc("devices.rename", { name: "desk2" });
    expect(r.error?.data).toMatchObject({ reason: "name_locked" });
    expect((await A.c.call("devices.list")).devices.map((d) => d.name)).toContain("desktop");
    expect((await B.c.call("relay.status")).device.name).toBe("desktop");
  });

  it("stopping works while waiting, and the other computer hears about it at every step", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    // Nobody joined yet.
    const lone = await A.c.call("devices.pair", { role: "invite" });
    const stopped = await A.c.call("devices.pairConfirm", {
      pairingId: lone.pairingId,
      accept: false,
    });
    expect(stopped.state).toBe("failed");
    expect(stopped.error).toBe("Linking stopped. Nothing got linked.");
    // Stopping twice is fine.
    expect(
      (await A.c.call("devices.pairConfirm", { pairingId: lone.pairingId, accept: false })).state,
    ).toBe("failed");
    // The joiner confirmed, then the inviter stops: the joiner hears it.
    const inv = await A.c.call("devices.pair", { role: "invite" });
    const join = await B.c.call("devices.pair", { role: "join" });
    const a = await until(async () => {
      const s = await A.c.call("devices.pairStatus", { pairingId: inv.pairingId });
      return s.state === "confirm" ? s : undefined;
    }, "inviter code");
    await until(async () => {
      const s = await B.c.call("devices.pairStatus", { pairingId: join.pairingId });
      return s.state === "confirm" ? s : undefined;
    }, "joiner code");
    const waiting = await B.c.call("devices.pairConfirm", {
      pairingId: join.pairingId,
      accept: true,
      code: a.sas,
    });
    expect(waiting.state).toBe("waiting_peer");
    await A.c.call("devices.pairConfirm", { pairingId: inv.pairingId, accept: false });
    const told = await until(async () => {
      const s = await B.c.call("devices.pairStatus", { pairingId: join.pairingId });
      return s.state === "failed" ? s : undefined;
    }, "joiner hears the stop");
    expect(told.error).toBe("The other computer stopped linking.");
    expect((await B.c.call("devices.list")).devices).toHaveLength(1);
  });

  it("both computers choosing Add are told to join on one of them", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const a = await A.c.call("devices.pair", { role: "invite" });
    const b = await B.c.call("devices.pair", { role: "invite" });
    const text = "Both computers are waiting. On one of them choose Join with a code instead.";
    for (const [c, id] of [
      [A.c, a.pairingId],
      [B.c, b.pairingId],
    ] as const) {
      await until(async () => {
        const s = await c.call("devices.pairStatus", { pairingId: id });
        return s.notice === text ? s : undefined;
      }, "both-add notice");
    }
  });

  it("both computers choosing Join are told to add on one of them", async () => {
    const relay = new FakeRelay();
    const A = await device(relay);
    const B = await device(relay);
    const a = await A.c.call("devices.pair", { role: "join" });
    await B.c.call("devices.pair", { role: "join" });
    await until(async () => {
      const s = await A.c.call("devices.pairStatus", { pairingId: a.pairingId });
      return s.notice ===
        "Both computers are joining. On one of them choose Add a computer instead."
        ? s
        : undefined;
    }, "both-join notice");
  });

  it("the daemon does not exit for being idle while a pairing runs", async () => {
    const relay = new FakeRelay();
    let exited = 0;
    const h = await startHarness({
      idleExitMs: 60_000,
      onIdleExit: () => exited++,
      relay: { connect: relay.connect, accessToken: pro, pairResendMs: 25 },
    });
    harnesses.push(h);
    const c = await h.authed();
    const p = await c.call("devices.pair", { role: "invite" });
    for (let i = 0; i < 3; i++) {
      h.clock.ms += 61_000;
      h.daemon.sweep();
    }
    expect(exited).toBe(0);
    await c.call("devices.pairConfirm", { pairingId: p.pairingId, accept: false });
    h.clock.ms += 61_000;
    h.daemon.sweep();
    await new Promise((r) => setTimeout(r, 50));
    expect(exited).toBe(1);
  });
});
