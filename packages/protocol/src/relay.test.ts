import { describe, expect, it } from "vitest";
import { newDeviceId, newMessageId, newSessionId } from "./ids.js";
import { parseRelayFrame, safeParse } from "./parse.js";
import { RELAY_CIPHERTEXT_MAX_CHARS, RelayPayload } from "./relay.js";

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
          isOrchestrator: false,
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
});
