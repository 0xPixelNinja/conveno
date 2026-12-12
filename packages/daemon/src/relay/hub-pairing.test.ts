// Linking, end to end: hubs on the fake relay, with the account service replaced.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webAddChallenge } from "@conveno/crypto";
import {
  type ApproverSetupStatusResponse,
  type DeviceId,
  type DeviceLinkStatusResponse,
  type LinkRequest,
  type LinkStatus,
  type Message,
  newDeviceId,
  newMessageId,
  newSessionId,
  type Session,
} from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { softApprover } from "../../../crypto/src/test-webauthn.js";
import type { NotifyInput } from "../notify.js";
import { type RelayHost, RelayHub } from "./hub.js";
import type { AccountCalls } from "./hub-account.js";
import { sendPayload } from "./hub-envelopes.js";
import { LINK_TEXT, type LinkTimes } from "./hub-pairing.js";
import { FakeRelay, testToken } from "./test-relay.js";

async function until<T>(
  f: () => T | undefined | false | Promise<T | undefined | false>,
  what: string,
): Promise<T> {
  const end = Date.now() + 5_000;
  for (;;) {
    const v = await f();
    if (v !== undefined && v !== false) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 80));

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});

/** The account service as a test drives it. */
function fakeAccount() {
  const f = {
    posted: [] as unknown[],
    web: false,
    status: { state: "waiting" } as DeviceLinkStatusResponse,
    deleted: 0,
    setup: { state: "waiting" } as ApproverSetupStatusResponse,
    calls: {} as AccountCalls,
  };
  f.calls = {
    postLinkRequest: async (body) => {
      f.posted.push(body);
      return { web: f.web };
    },
    linkRequestStatus: async () => f.status,
    deleteLinkRequest: async () => {
      f.deleted++;
    },
    startApproverSetup: async () => ({ ticket: "t1", url: "https://approve.example/setup#t1" }),
    approverSetupStatus: async () => f.setup,
  };
  return f;
}

interface Dev {
  hub: RelayHub;
  id: DeviceId;
  account: ReturnType<typeof fakeAccount>;
  /** `devices.request` events, in order. */
  events: LinkRequest[];
  notified: NotifyInput[];
  /** System messages for local sessions, such as a bounce. */
  notices: { event: string; detail: string }[];
  /** Milliseconds this computer's clock runs ahead. */
  clock: { t: number };
  /** Whether the app is connected, so no system notification is needed. */
  app: { open: boolean };
}

interface DevOptions {
  plan?: "free" | "pro";
  times?: Partial<LinkTimes>;
  sessions?: Session[];
}

function dev(relay: FakeRelay, o: DevOptions = {}): Dev {
  const dir = mkdtempSync(join(tmpdir(), "conveno-link-"));
  const events: LinkRequest[] = [];
  const notified: NotifyInput[] = [];
  const notices: Dev["notices"] = [];
  const clock = { t: 0 };
  const app = { open: false };
  const account = fakeAccount();
  const host: RelayHost = {
    log: { path: "", error: () => {}, note: () => {} },
    localSessions: () => o.sessions ?? [],
    deliverLocal: () => undefined,
    notify: (_to, event, detail) => notices.push({ event, detail }),
    requestChanged: (r) => events.push(r),
    hasSubscriber: () => app.open,
  };
  const hub = new RelayHub({
    dataDir: dir,
    platform: process.platform,
    host,
    now: () => new Date(Date.now() + clock.t),
    accessToken: async (_refresh, did) =>
      testToken({ sub: "u", plan: o.plan ?? "pro", exp: 4e9, did }),
    renewToken: async () => null,
    connect: relay.connect,
    publishIntervalMs: 20,
    changeDebounceMs: 20,
    account: account.calls,
    systemNotify: (n) => notified.push(n),
    linkTimes: { resendMs: 10, webPollMs: 10, ...o.times },
  });
  cleanup.push(() => {
    hub.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  hub.start();
  return { hub, id: hub.identity.deviceId, account, events, notified, notices, clock, app };
}

const isMember = (d: Dev) => d.hub.chainState?.members.has(d.id) ?? false;
const firstComputer = async (relay: FakeRelay, o?: DevOptions) => {
  const d = dev(relay, o);
  await until(() => isMember(d), "the first computer's list");
  return d;
};
const requestFrom = (old: Dev, fresh: Dev, state?: LinkRequest["state"]) =>
  until(
    () =>
      old.hub
        .requests()
        .requests.find(
          (r) => r.deviceId === fresh.id && (state === undefined || r.state === state),
        ),
    `a ${state ?? ""} request`,
  );
const linkState = (d: Dev, s: LinkStatus, state: LinkStatus["state"]) =>
  until(() => {
    const x = d.hub.linkStatus({ linkId: s.linkId });
    return x.state === state ? x : undefined;
  }, `link ${state}`);

/** Walks a new computer through to the number, on both. */
async function toNumber(old: Dev, fresh: Dev) {
  const st = await fresh.hub.linkStart();
  const req = await requestFrom(old, fresh, "new");
  await old.hub.requestAnswer({ requestId: req.requestId, answer: "check" });
  const mine = await linkState(fresh, st, "confirm");
  const theirs = await requestFrom(old, fresh, "confirm");
  return { st, req, mine, theirs };
}

/** A complete link with both Yes presses. */
async function link(old: Dev, fresh: Dev) {
  const n = await toNumber(old, fresh);
  fresh.hub.linkAnswer({ linkId: n.st.linkId, accept: true });
  await old.hub.requestAnswer({ requestId: n.req.requestId, answer: "yes" });
  await linkState(fresh, n.st, "done");
  return n;
}

describe("the first computer", () => {
  it("starts the device list by itself when the relay holds none", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    expect(relay.members()).toEqual(new Set([A.id]));
    expect((await A.hub.status()).state).toBe("connected");
  });

  it("leaves a computer that lost the race as a new computer that can link", async () => {
    const relay = new FakeRelay();
    const one = dev(relay);
    const two = dev(relay);
    await until(() => relay.list, "a list");
    const winner = relay.members().has(one.id) ? one : two;
    const loser = winner === one ? two : one;
    await until(async () => (await loser.hub.status()).state === "unpaired", "unpaired");
    expect(relay.members().size).toBe(1);
    await expect(loser.hub.linkStart()).resolves.toMatchObject({ state: "waiting" });
  });
});

describe("linking a new computer", () => {
  it("adds it to the list once both people compare the number and say yes", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const n = await link(A, B);
    expect(n.mine.sas).toBe(n.theirs.sas);
    expect(n.mine.sas).toMatch(/^\d{4} \d{4}$/);
    expect(relay.members()).toEqual(new Set([A.id, B.id]));
    expect(B.hub.chainState?.members.has(B.id)).toBe(true);
    expect(B.hub.linkStatus({ linkId: n.st.linkId }).via).toBe("computer");
    await until(() => A.hub.requests().requests[0]?.state === "done", "done on the old computer");
  });

  it("names the new computer in the request from its hint", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    await B.hub.linkStart();
    const req = await requestFrom(A, B, "new");
    expect(req.name).toBe(B.hub.record().name);
    expect(req.platform).toBeDefined();
  });

  it("reports how many linked computers are connected while it waits", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    await until(() => B.hub.linkStatus({ linkId: st.linkId }).online === 1, "one online");
    A.hub.stop();
    await until(() => B.hub.linkStatus({ linkId: st.linkId }).online === 0, "none online");
  });

  it("shows a fresh request id when the new computer tries again", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const first = await B.hub.linkStart();
    const one = await requestFrom(A, B, "new");
    B.hub.linkAnswer({ linkId: first.linkId, accept: false });
    await B.hub.linkStart();
    const two = await until(
      () =>
        A.hub.requests().requests.find((r) => r.state === "new" && r.requestId !== one.requestId),
      "the second request",
    );
    expect(two.requestId).not.toBe(one.requestId);
  });

  it("drops the request on linked computers when the new computer cancels", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    const req = await requestFrom(A, B, "new");
    B.hub.linkAnswer({ linkId: st.linkId, accept: false });
    await until(
      () =>
        A.hub.requests().requests.find((r) => r.requestId === req.requestId)?.state === "failed",
      "the request ended",
    );
    expect(B.hub.linkStatus({ linkId: st.linkId }).reason).toBe("cancelled");
  });

  it("drops a request 10 seconds after the last commit", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay, { times: { requestMs: 60 } });
    const B = dev(relay);
    await B.hub.linkStart();
    await requestFrom(A, B, "new");
    B.hub.stop();
    await until(() => A.hub.requests().requests.length === 0, "the request to go");
  });

  it("answers a later offer with busy and takes the first", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    await link(A, B);
    const C = dev(relay);
    const st = await C.hub.linkStart();
    const onA = await requestFrom(A, C, "new");
    const onB = await requestFrom(B, C, "new");
    await A.hub.requestAnswer({ requestId: onA.requestId, answer: "check" });
    await linkState(C, st, "confirm");
    await B.hub.requestAnswer({ requestId: onB.requestId, answer: "check" });
    await until(
      () => B.hub.requests().requests.find((r) => r.requestId === onB.requestId)?.state === "taken",
      "taken on the second computer",
    );
    expect(C.hub.linkStatus({ linkId: st.linkId }).peer?.deviceId).toBe(A.id);
  });
});

describe("saying no", () => {
  it("Not me ends the link on both, before any number", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    const req = await requestFrom(A, B, "new");
    const answered = await A.hub.requestAnswer({ requestId: req.requestId, answer: "notme" });
    expect(answered.state).toBe("failed");
    const s = await linkState(B, st, "failed");
    expect(s.reason).toBe("declined");
    expect(s.sas).toBeUndefined();
    expect(relay.members()).toEqual(new Set([A.id]));
  });

  it("a No on the old computer's number ends the link on both and adds nothing", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const n = await toNumber(A, B);
    await A.hub.requestAnswer({ requestId: n.req.requestId, answer: "no" });
    const s = await linkState(B, n.st, "failed");
    expect(s.reason).toBe("mismatch");
    expect(relay.members()).toEqual(new Set([A.id]));
  });

  it("a No on the new computer's number ends the link on both and adds nothing", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const n = await toNumber(A, B);
    const s = B.hub.linkAnswer({ linkId: n.st.linkId, accept: false });
    expect(s.state).toBe("failed");
    await until(
      () =>
        A.hub.requests().requests.find((r) => r.requestId === n.req.requestId)?.state === "failed",
      "the request failed",
    );
    expect(relay.members()).toEqual(new Set([A.id]));
  });

  it("ignores a new computer it refused, for an hour", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const first = await B.hub.linkStart();
    const req = await requestFrom(A, B, "new");
    await A.hub.requestAnswer({ requestId: req.requestId, answer: "notme" });
    await linkState(B, first, "failed");
    await B.hub.linkStart();
    await settle();
    expect(A.hub.requests().requests.filter((r) => r.state === "new")).toEqual([]);
    A.clock.t += 3_600_001;
    await B.hub.linkStart();
    await requestFrom(A, B, "new");
  });

  it("warns on the third refusal of the same new computer within a day", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const refuse = async () => {
      A.clock.t += 3_600_001;
      await B.hub.linkStart();
      const req = await until(
        () => A.hub.requests().requests.find((r) => r.state === "new"),
        "a new request",
      );
      const out = await A.hub.requestAnswer({ requestId: req.requestId, answer: "notme" });
      A.hub.inbox.delete(req.requestId);
      return out;
    };
    expect((await refuse()).error).not.toMatch(/sign out everywhere/);
    expect((await refuse()).error).not.toMatch(/sign out everywhere/);
    expect((await refuse()).error).toMatch(/sign out everywhere/);
  });
});

describe("time limits", () => {
  it("a new computer gives up when nobody answers", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    A.hub.stop();
    const B = dev(relay, { times: { waitMs: 60 } });
    const st = await B.hub.linkStart();
    const s = await linkState(B, st, "failed");
    expect(s.reason).toBe("timeout");
  });

  it("both computers give up when the number is not answered in time", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay, { times: { numberMs: 80 } });
    const B = dev(relay, { times: { numberMs: 80 } });
    const n = await toNumber(A, B);
    await linkState(B, n.st, "failed");
    await until(
      () =>
        A.hub.requests().requests.find((r) => r.requestId === n.req.requestId)?.state === "failed",
      "the request failed",
    );
    expect(relay.members()).toEqual(new Set([A.id]));
  });

  it("says what to do after a while with no answer", async () => {
    const relay = new FakeRelay();
    await firstComputer(relay);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    await until(() => B.hub.linkReady, "connected");
    expect(B.hub.linkStatus({ linkId: st.linkId }).notice).toBeUndefined();
    B.clock.t += 21_000;
    expect(B.hub.linkStatus({ linkId: st.linkId }).notice).toBe(LINK_TEXT.nothingYet);
  });
});

describe("what a new computer trusts", () => {
  /** A raw linked computer: in the list, connected, saying what a test needs. */
  async function rawMember(relay: FakeRelay, inList = true) {
    const { createChain, generateIdentity, publicRecord, encodePairMessage } = await import(
      "@conveno/crypto"
    );
    const id = generateIdentity(newDeviceId());
    const pub = publicRecord(id, "desktop");
    const link = relay.connect({
      url: "wss://relay.test",
      identity: id,
      token: testToken({ sub: "u", plan: "pro", exp: 4e9, did: id.deviceId }),
      events: { ready: () => {}, down: () => {}, frame: () => {} },
    });
    link.start();
    cleanup.push(() => link.stop());
    await until(() => relay.links.has(id.deviceId), "the raw computer connected");
    if (inList) {
      link.send({ t: "list", v: 1, chain: createChain(id, pub, Date.now()) });
      await until(() => relay.list, "its list");
    }
    return {
      id: id.deviceId,
      abort: (to: DeviceId, pairingId: string, reason: "removed" | "cancelled") =>
        link.send({
          t: "pair",
          v: 1,
          fromDevice: id.deviceId,
          toDevice: to,
          data: encodePairMessage({ type: "abort", pairingId, reason }),
        }),
    };
  }

  it("takes 'removed' from a connected linked computer before any offer", async () => {
    const relay = new FakeRelay();
    const M = await rawMember(relay);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    await until(() => B.hub.online.has(M.id), "B sees the linked computer");
    const pairingId = B.hub.linking?.flow.pairingId ?? "";
    M.abort(B.id, pairingId, "removed");
    const s = await linkState(B, st, "failed");
    expect(s.reason).toBe("removed");
  });

  it("ignores an abort from a computer outside the list, and any other reason before an offer", async () => {
    const relay = new FakeRelay();
    const M = await rawMember(relay);
    const outsider = await rawMember(relay, false);
    const B = dev(relay);
    const st = await B.hub.linkStart();
    await until(() => B.hub.online.has(M.id), "B sees the linked computer");
    const pairingId = B.hub.linking?.flow.pairingId ?? "";
    M.abort(B.id, pairingId, "cancelled");
    outsider.abort(B.id, pairingId, "removed");
    await settle();
    expect(B.hub.linkStatus({ linkId: st.linkId }).state).toBe("waiting");
  });

  it("does not link when the relay does not hold the welcome's list", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    const genesis = relay.list ?? [];
    relay.listFor = (d) => (d === B.id ? genesis : relay.list);
    const n = await toNumber(A, B);
    B.hub.linkAnswer({ linkId: n.st.linkId, accept: true });
    await A.hub.requestAnswer({ requestId: n.req.requestId, answer: "yes" });
    const s = await linkState(B, n.st, "failed");
    expect(s.error).toBe(LINK_TEXT.interference);
    expect(B.hub.chain).toBeUndefined();
  });
});

describe("the plan", () => {
  it("shows a request as failed with the limit when the old computer's plan is full", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay, { plan: "free" });
    const B = dev(relay, { plan: "free" });
    await link(A, B);
    const C = dev(relay, { plan: "pro" });
    await C.hub.linkStart();
    const req = await until(
      () => A.hub.requests().requests.find((r) => r.deviceId === C.id && r.state === "failed"),
      "a failed request",
    );
    expect(req.reason).toBe("device_limit");
  });

  it("tells a new computer the relay turned away for the plan's limit", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay, { plan: "free" });
    const B = dev(relay, { plan: "free" });
    await link(A, B);
    const C = dev(relay, { plan: "free" });
    await until(() => C.hub.deviceLimit, "the relay's refusal");
    const s = await C.hub.linkStart();
    expect(s).toMatchObject({ state: "failed", reason: "device_limit" });
  });
});

describe("notifications", () => {
  it("notifies once about a request when no app is connected", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    await B.hub.linkStart();
    await requestFrom(A, B, "new");
    expect(A.notified.map((n) => n.key)).toEqual([`link:${B.id}`]);
  });

  it("does not notify when the app is connected", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    A.app.open = true;
    const B = dev(relay);
    await B.hub.linkStart();
    await requestFrom(A, B, "new");
    expect(A.notified).toEqual([]);
  });

  it("reports each change of a request to the app", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const B = dev(relay);
    await link(A, B);
    expect(A.events.map((e) => e.state)).toEqual([
      "new",
      "checking",
      "confirm",
      "waiting_peer",
      "done",
    ]);
  });
});

describe("linking from the web", () => {
  /** A has web approval set up with a software passkey. */
  async function withApprover(A: Dev) {
    const soft = softApprover(-7);
    A.account.setup = {
      state: "ready",
      credential: {
        ...soft.register("t1"),
        publicKey: soft.approver.publicKey,
        alg: soft.approver.alg,
      },
    };
    const started = await A.hub.webApproval({ action: "start" });
    expect(started.url).toBe("https://approve.example/setup#t1");
    await until(
      async () => (await A.hub.webApproval({ action: "status" })).state === "confirm",
      "the passkey",
    );
    const done = await A.hub.webApproval({ action: "add", ticket: "t1" });
    return { soft, approverId: done.approvers[0]?.approverId as DeviceId, done };
  }

  /** The new computer waits, the page approves with the passkey, and the computer joins. */
  async function approveOnWeb(
    passkey: { soft: ReturnType<typeof softApprover>; approverId: DeviceId },
    C: Dev,
  ) {
    C.account.web = true;
    const st = await C.hub.linkStart();
    const body = (await until(
      () => C.account.posted.find((b) => (b as { seq?: number } | undefined)?.seq !== undefined),
      "the link request",
    )) as { seq: number; prev: string; ts: number; device: ReturnType<RelayHub["record"]> };
    const assertion = passkey.soft.assert(webAddChallenge(body));
    C.account.status = {
      state: "approved",
      approval: { approverId: passkey.approverId, ...assertion },
    };
    await linkState(C, st, "done");
    return st;
  }

  it("sets up an approver from a linked computer and lists it", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const { done } = await withApprover(A);
    expect(done.state).toBe("on");
    expect(done.approvers).toHaveLength(1);
    expect(A.hub.devices().approvers).toHaveLength(1);
  });

  it("removes an approver", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const { approverId } = await withApprover(A);
    const out = await A.hub.webApproval({ action: "remove", approverId });
    expect(out).toMatchObject({ state: "off", approvers: [] });
  });

  it("joins with the web's assertion and is marked as linked from the web", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const passkey = await withApprover(A);
    const C = dev(relay);
    const st = await approveOnWeb(passkey, C);
    expect(C.hub.linkStatus({ linkId: st.linkId }).via).toBe("web");
    const entry = A.hub.devices().devices.find((d) => d.deviceId === C.id);
    await until(
      () => A.hub.devices().devices.some((d) => d.deviceId === C.id),
      "A adopts the list",
    );
    expect(entry ?? A.hub.devices().devices.find((d) => d.deviceId === C.id)).toMatchObject({
      via: "web",
    });
    expect(C.account.deleted).toBeGreaterThan(0);
  });

  it("ends the link when the web says no", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    await withApprover(A);
    const C = dev(relay);
    C.account.web = true;
    const st = await C.hub.linkStart();
    await until(() => C.account.posted.length > 0, "the request");
    C.account.status = { state: "declined" };
    const s = await linkState(C, st, "failed");
    expect(s.error).toBe(LINK_TEXT.webDeclined);
  });

  it("notifies about a web add, holds back from it, and Keep it ends the hold here and there", async () => {
    const relay = new FakeRelay();
    const at = new Date().toISOString();
    const session = {
      id: newSessionId(),
      name: "api",
      cli: "claude",
      cwd: "/tmp",
      status: "idle",
      deliveryTier: "inbox",
      spawned: false,
      spawnDepth: 0,
      startedAt: at,
      lastSeenAt: at,
    } as Session;
    const A = await firstComputer(relay, { sessions: [session] });
    const B = dev(relay, { sessions: [session] });
    await link(A, B);
    const passkey = await withApprover(A);
    const C = dev(relay);
    await approveOnWeb(passkey, C);
    await until(
      () => B.hub.devices().devices.some((d) => d.deviceId === C.id),
      "B adopts the list",
    );
    expect(A.notified.some((n) => n.key === `web:${C.id}`)).toBe(true);
    const held = (d: Dev) => d.hub.devices().devices.find((x) => x.deviceId === C.id)?.held;
    expect(held(A)).toBe(true);
    expect(held(B)).toBe(true);
    await until(() => A.hub.online.has(C.id), "A sees C");
    await settle();
    expect(C.hub.remoteSessions()).toHaveLength(0);
    A.hub.keep({ device: C.id });
    await until(() => !held(B), "Keep it reaches B");
    expect(held(A)).toBeUndefined();
    await until(() => C.hub.remoteSessions().length === 2, "both computers share with it");
  });

  it("ends the hold by itself after the hour", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const passkey = await withApprover(A);
    const C = dev(relay);
    await approveOnWeb(passkey, C);
    await until(() => A.hub.devices().devices.find((d) => d.deviceId === C.id)?.held, "the hold");
    A.clock.t += 3_600_001;
    expect(A.hub.devices().devices.find((d) => d.deviceId === C.id)?.held).toBeUndefined();
  });

  it("bounces a held computer's messages as not allowed", async () => {
    const relay = new FakeRelay();
    const A = await firstComputer(relay);
    const passkey = await withApprover(A);
    const C = dev(relay);
    await approveOnWeb(passkey, C);
    await until(() => C.hub.chainState?.members.has(A.id), "C holds the list");
    await until(() => C.hub.online.has(A.id), "C sees A");
    const from = newSessionId();
    const to = newSessionId();
    const message = {
      id: newMessageId(),
      from,
      to,
      kind: "text",
      body: { text: "hello" },
      urgent: false,
      createdAt: new Date().toISOString(),
    } as Message;
    C.hub.sent.set(message.id, {
      fromSession: from,
      toDevice: A.id,
      toSession: to,
      toName: "api",
      at: Date.now(),
    });
    sendPayload(C.hub, A.id, { type: "message", toSession: to, message });
    await until(() => C.notices.find((n) => n.event === "message.bounced"), "the bounce");
  });
});
