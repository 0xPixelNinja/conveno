import { describe, expect, it } from "vitest";
import { newDeviceId, newMessageId, newSessionId } from "./ids.js";
import { parseRelayFrame, safeParse } from "./parse.js";
import { RELAY_CIPHERTEXT_MAX_CHARS, RelayPayload } from "./relay.js";
import { compareVersions, meetsMinVersion } from "./version.js";

const b64 = (n: number) => btoa(String.fromCharCode(...new Uint8Array(n).fill(7)));

const hello = () => ({
  t: "hello",
  v: 1,
  deviceId: newDeviceId(),
  signingKey: b64(32),
  sig: b64(64),
});
const envelope = () => ({
  t: "envelope",
  v: 1,
  id: newMessageId(),
  fromDevice: newDeviceId(),
  toDevice: newDeviceId(),
  ts: 1_764_235_800_000,
  head: "ab".repeat(32),
  len: 3,
  enc: b64(32),
  ciphertext: b64(100),
  sig: b64(64),
});

describe("RelayFrame", () => {
  it("accepts each frame type", () => {
    expect(parseRelayFrame({ t: "challenge", v: 1, nonce: b64(32) }).ok).toBe(true);
    expect(parseRelayFrame(hello()).ok).toBe(true);
    expect(parseRelayFrame({ t: "ready", v: 1, deviceId: newDeviceId(), online: [] }).ok).toBe(
      true,
    );
    expect(parseRelayFrame({ t: "presence", v: 1, deviceId: newDeviceId(), online: true }).ok).toBe(
      true,
    );
    expect(parseRelayFrame(envelope()).ok).toBe(true);
    expect(parseRelayFrame({ t: "ack", id: newMessageId() }).ok).toBe(true);
    expect(parseRelayFrame({ t: "pair", v: 1, fromDevice: newDeviceId(), data: b64(10) }).ok).toBe(
      true,
    );
    expect(parseRelayFrame({ t: "error", code: "rate_limited", message: "slow down" }).ok).toBe(
      true,
    );
    expect(parseRelayFrame({ t: "list", v: 1, chain: [] }).ok).toBe(true);
    expect(parseRelayFrame({ t: "join", v: 1, entry: { seq: 3 } }).ok).toBe(true);
  });

  it("carries the online count to a device outside the list, and a reject reason", () => {
    const head = "ab".repeat(32);
    const list = parseRelayFrame({ t: "list", v: 1, chain: [], head, length: 2, online: 1 });
    expect(list.ok && list.value.t === "list" && list.value.online).toBe(1);
    expect(parseRelayFrame({ t: "list", v: 1, chain: [], online: -1 }).ok).toBe(false);
    const rejected = parseRelayFrame({
      t: "error",
      code: "list_rejected",
      message: "stale",
      reason: "stale",
    });
    expect(rejected.ok && rejected.value.t === "error" && rejected.value.reason).toBe("stale");
    expect(parseRelayFrame({ t: "join", v: 1, entry: "x" }).ok).toBe(false);
    expect(parseRelayFrame({ t: "join", v: 1 }).ok).toBe(false);
  });

  it("has no unbind frame, and bounds the list and the envelope's list head", () => {
    expect(parseRelayFrame({ t: "unbind", v: 1, deviceId: newDeviceId() }).ok).toBe(false);
    expect(parseRelayFrame({ t: "list", v: 1, chain: new Array(513).fill({}) }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), head: "AB".repeat(32) }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), len: 0 }).ok).toBe(false);
    const { head: _h, ...noHead } = envelope();
    expect(parseRelayFrame(noHead).ok).toBe(false);
  });

  it("rejects unknown frame types and wrong versions", () => {
    expect(parseRelayFrame({ ...hello(), t: "ping" }).ok).toBe(false);
    expect(parseRelayFrame({ ...hello(), v: 2 }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), v: 0 }).ok).toBe(false);
  });

  it("takes an optional client in hello, and a minimum version in errors", () => {
    // A hello as 0.2.0-rc.16 sends it: no client.
    const old = parseRelayFrame(hello());
    expect(old.ok && old.value.t === "hello" && old.value.client).toBe(undefined);
    const client = { name: "conveno-cli", version: "0.2.0" };
    expect(parseRelayFrame({ ...hello(), client }).ok).toBe(true);
    expect(parseRelayFrame({ ...hello(), client: { name: "conveno-cli", version: "" } }).ok).toBe(
      false,
    );
    const e = { t: "error", code: "upgrade_required", message: "update", minVersion: "0.3.0" };
    const r = parseRelayFrame(e);
    expect(r.ok && r.value.t === "error" && r.value.minVersion).toBe("0.3.0");
  });

  it("rejects non-base64 and wrong-length keys and signatures", () => {
    expect(parseRelayFrame({ ...envelope(), ciphertext: "not base64!" }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), sig: "abc" }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), sig: b64(63) }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), enc: b64(16) }).ok).toBe(false);
    expect(parseRelayFrame({ ...hello(), signingKey: b64(33) }).ok).toBe(false);
    expect(parseRelayFrame({ t: "challenge", v: 1, nonce: b64(16) }).ok).toBe(false);
  });

  it("bounds ciphertext size", () => {
    const ok = "A".repeat(RELAY_CIPHERTEXT_MAX_CHARS);
    expect(parseRelayFrame({ ...envelope(), ciphertext: ok }).ok).toBe(true);
    expect(parseRelayFrame({ ...envelope(), ciphertext: `${ok}AAAA` }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), ciphertext: "" }).ok).toBe(false);
  });

  it("rejects bad ids and timestamps", () => {
    expect(parseRelayFrame({ ...hello(), deviceId: "dev" }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), toDevice: "x" }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), ts: -1 }).ok).toBe(false);
    expect(parseRelayFrame({ ...envelope(), ts: 1.5 }).ok).toBe(false);
    expect(parseRelayFrame({ t: "ack" }).ok).toBe(false);
  });

  it("an envelope carries no plaintext fields (metadata only)", () => {
    const r = parseRelayFrame({ ...envelope(), body: { text: "secret" }, kind: "text" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).not.toHaveProperty("body");
      expect(r.value).not.toHaveProperty("kind");
    }
  });
});

describe("RelayPayload", () => {
  it("accepts a message and a bounce", () => {
    const message = {
      id: newMessageId(),
      from: newSessionId(),
      to: "web",
      kind: "text",
      body: { text: "hi" },
      urgent: false,
      createdAt: "2026-11-27T09:30:00.000Z",
    };
    expect(
      safeParse(RelayPayload, { type: "message", toSession: newSessionId(), message }).ok,
    ).toBe(true);
    expect(
      safeParse(RelayPayload, {
        type: "bounce",
        messageId: newMessageId(),
        toSession: newSessionId(),
        fromSession: newSessionId(),
        reason: "session_offline",
      }).ok,
    ).toBe(true);
  });

  it("strips process ids from published sessions", () => {
    const r = safeParse(RelayPayload, {
      type: "sessions",
      deviceName: "laptop",
      seq: 1,
      sessions: [
        {
          id: newSessionId(),
          name: "web",
          cli: "claude",
          deviceId: newDeviceId(),
          cwd: "/w",
          status: "idle",
          deliveryTier: "next_turn",
          spawnDepth: 0,
          startedAt: "2026-11-27T09:30:00.000Z",
          lastSeenAt: "2026-11-27T09:30:00.000Z",
          hostPid: 42,
        },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.value.type === "sessions")
      expect(r.value.sessions[0]).not.toHaveProperty("hostPid");
  });

  it("never sends a need: only that the session waits", () => {
    const r = safeParse(RelayPayload, {
      type: "sessions",
      deviceName: "laptop",
      seq: 1,
      sessions: [
        {
          id: newSessionId(),
          name: "web",
          cli: "claude",
          deviceId: newDeviceId(),
          cwd: "/w",
          status: "waiting_on_question",
          deliveryTier: "acp",
          spawnDepth: 1,
          startedAt: "2026-11-27T09:30:00.000Z",
          lastSeenAt: "2026-11-27T09:30:00.000Z",
          startedByName: "planner",
          waitingForYou: true,
          waiting: true,
          needsYou: [
            {
              id: "q-1",
              kind: "question",
              text: "Which branch?",
              answerable: "here",
              since: "2026-11-27T09:30:00.000Z",
            },
          ],
        },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.value.type === "sessions") {
      const s = r.value.sessions[0];
      expect(s).not.toHaveProperty("needsYou");
      expect(s).not.toHaveProperty("startedByName");
      expect(s).not.toHaveProperty("waitingForYou");
      expect(s?.waiting).toBe(true);
      expect(JSON.stringify(s)).not.toContain("Which branch");
    }
  });
});

describe("client versions", () => {
  it("orders versions as semver does", () => {
    expect(compareVersions("0.2.0-rc.16", "0.2.0-rc.9")).toBe(1);
    expect(compareVersions("0.2.0-rc.16", "0.2.0")).toBe(-1);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareVersions("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareVersions("1.0.0+build", "1.0.0")).toBe(0);
    expect(compareVersions("dev", "1.0.0")).toBe(undefined);
  });

  it("lets everyone in without a minimum, and no unversioned client in with one", () => {
    expect(meetsMinVersion(undefined, undefined)).toBe(true);
    expect(meetsMinVersion(undefined, " ")).toBe(true);
    expect(meetsMinVersion(undefined, "0.2.0")).toBe(false);
    expect(meetsMinVersion("garbage", "0.2.0")).toBe(false);
    expect(meetsMinVersion("0.2.0-rc.16", "0.2.0")).toBe(false);
    expect(meetsMinVersion("0.2.0", "0.2.0")).toBe(true);
    expect(meetsMinVersion("0.3.1", "0.2.0")).toBe(true);
  });
});
