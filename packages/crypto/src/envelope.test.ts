import { newDeviceId, newMessageId, type RelayEnvelope } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { fromBase64, toBase64 } from "./bytes.js";
import {
  ENVELOPE_MAX_AGE_MS,
  ENVELOPE_MAX_FUTURE_MS,
  MemoryReplayGuard,
  openEnvelope,
  sealEnvelope,
} from "./envelope.js";
import { signRelayHello, verifyRelayHello } from "./hello.js";
import {
  type DeviceIdentity,
  type DevicePublic,
  generateIdentity,
  parseIdentity,
  publicRecord,
  serializeIdentity,
} from "./identity.js";

const NOW = 1_800_000_000_000;
const LIST = { head: "ab".repeat(32), length: 3 };
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

function device(name: string): { id: DeviceIdentity; pub: DevicePublic } {
  const id = generateIdentity(newDeviceId());
  return { id, pub: publicRecord(id, name) };
}

function setup() {
  const a = device("laptop");
  const b = device("desktop");
  const known = new Map<string, DevicePublic>([
    [a.pub.deviceId, a.pub],
    [b.pub.deviceId, b.pub],
  ]);
  const seal = (text: string, ts = NOW) =>
    sealEnvelope({
      sender: a.id,
      recipient: b.pub,
      id: newMessageId(),
      plaintext: enc(text),
      ts,
      list: LIST,
    });
  const open = (env: RelayEnvelope, replay = new MemoryReplayGuard(), now = NOW) =>
    dec(openEnvelope(env, { self: b.id, sender: (d) => known.get(d), replay, now }));
  return { a, b, known, seal, open };
}

/** Flip one bit of a base64 field. */
function flip(b64: string, byte = 0): string {
  const raw = fromBase64(b64);
  raw[byte] = (raw[byte] as number) ^ 1;
  return toBase64(raw);
}

describe("sealed envelopes", () => {
  it("round-trips between two devices", () => {
    const { seal, open } = setup();
    const env = seal("hello from the laptop");
    expect(env.t).toBe("envelope");
    expect(open(env)).toBe("hello from the laptop");
  });

  it("does not leak the plaintext into the frame", () => {
    const { seal } = setup();
    const env = seal("very secret repo name");
    expect(JSON.stringify(env)).not.toContain("secret");
  });

  it("uses a fresh ephemeral key per envelope", () => {
    const { seal } = setup();
    expect(seal("x").enc).not.toBe(seal("x").enc);
  });

  it("refuses a replayed envelope", () => {
    const { seal, open } = setup();
    const env = seal("once");
    const replay = new MemoryReplayGuard();
    expect(open(env, replay)).toBe("once");
    expect(() => open(env, replay)).toThrow(expect.objectContaining({ code: "replay" }));
  });

  it("refuses a replay before checking its signature, so replays are cheap", () => {
    const { seal, open } = setup();
    const env = seal("once");
    const replay = new MemoryReplayGuard();
    open(env, replay);
    // A replay with a broken signature is refused as a replay: no signature check, no decryption.
    const broken = { ...env, sig: `${env.sig.startsWith("A") ? "B" : "A"}${env.sig.slice(1)}` };
    expect(() => open(broken, replay)).toThrow(expect.objectContaining({ code: "replay" }));
  });

  it("leaves recording the id to the caller when asked", () => {
    const { seal, b, known } = setup();
    const env = seal("later");
    const replay = new MemoryReplayGuard();
    openEnvelope(env, { self: b.id, sender: (d) => known.get(d), replay, now: NOW, record: false });
    expect(replay.has(env.id)).toBe(false);
  });

  it("refuses an envelope outside the time window", () => {
    const { seal, open } = setup();
    expect(() => open(seal("old", NOW - ENVELOPE_MAX_AGE_MS - 1))).toThrow(
      expect.objectContaining({ code: "stale" }),
    );
    expect(() => open(seal("future", NOW + ENVELOPE_MAX_FUTURE_MS + 1))).toThrow(
      expect.objectContaining({ code: "stale" }),
    );
  });

  it("refuses an envelope for another device", () => {
    const { a, seal, known } = setup();
    const env = seal("not for you");
    const c = device("phone");
    known.set(c.pub.deviceId, c.pub);
    expect(() =>
      openEnvelope(env, {
        self: c.id,
        sender: (d) => known.get(d),
        replay: new MemoryReplayGuard(),
        now: NOW,
      }),
    ).toThrow(expect.objectContaining({ code: "wrong_recipient" }));
    // Rewriting toDevice breaks the signature.
    expect(() =>
      openEnvelope(
        { ...env, toDevice: c.pub.deviceId },
        { self: c.id, sender: (d) => known.get(d), replay: new MemoryReplayGuard(), now: NOW },
      ),
    ).toThrow(expect.objectContaining({ code: "bad_signature" }));
    expect(a).toBeDefined();
  });

  it("refuses an unknown or revoked sender", () => {
    const { a, seal, known, open } = setup();
    const env = seal("hi");
    known.delete(a.pub.deviceId);
    expect(() => open(env)).toThrow(expect.objectContaining({ code: "unknown_sender" }));
  });

  it("detects tampering with every header field and the ciphertext", () => {
    const { seal, open } = setup();
    const env = seal("tamper me");
    const cases: RelayEnvelope[] = [
      { ...env, id: newMessageId() },
      { ...env, ts: env.ts + 1 },
      // The sender's list head is signed: a relay cannot rewrite what one device says to another.
      { ...env, head: "cd".repeat(32) },
      { ...env, len: env.len + 1 },
      { ...env, enc: flip(env.enc) },
      { ...env, ciphertext: flip(env.ciphertext) },
      { ...env, ciphertext: flip(env.ciphertext, fromBase64(env.ciphertext).length - 1) },
      { ...env, sig: flip(env.sig) },
    ];
    for (const c of cases) {
      expect(() => open(c)).toThrow(expect.objectContaining({ code: "bad_signature" }));
    }
  });

  it("a relay that re-signs cannot pass: the signature key comes from the device list", () => {
    const { b, seal, known } = setup();
    const env = seal("x");
    // The attacker knows the sender id but holds a different key.
    const mallory = device("mallory");
    const forged = sealEnvelope({
      sender: { ...mallory.id, deviceId: env.fromDevice },
      recipient: known.get(b.pub.deviceId) as DevicePublic,
      id: newMessageId(),
      plaintext: enc("forged"),
      ts: NOW,
      list: LIST,
    });
    expect(() =>
      openEnvelope(forged, {
        self: b.id,
        sender: (d) => known.get(d),
        replay: new MemoryReplayGuard(),
        now: NOW,
      }),
    ).toThrow(expect.objectContaining({ code: "bad_signature" }));
  });

  it("a stolen signing key alone cannot forge: HPKE auth checks the sender's X25519 key", () => {
    const { a, b, known } = setup();
    const mallory = device("mallory");
    // Signing key of a, X25519 key of mallory.
    const hybrid: DeviceIdentity = {
      ...a.id,
      kxSecretKey: mallory.id.kxSecretKey,
      kxPublicKey: mallory.id.kxPublicKey,
    };
    const env = sealEnvelope({
      sender: hybrid,
      recipient: b.pub,
      id: newMessageId(),
      plaintext: enc("forged"),
      ts: NOW,
      list: LIST,
    });
    expect(() =>
      openEnvelope(env, {
        self: b.id,
        sender: (d) => known.get(d),
        replay: new MemoryReplayGuard(),
        now: NOW,
      }),
    ).toThrow(expect.objectContaining({ code: "decrypt_failed" }));
  });

  it("a failed decryption does not mark the id as seen", () => {
    const { a, b, known } = setup();
    const mallory = device("mallory");
    const id = newMessageId();
    const hybrid = { ...a.id, kxSecretKey: mallory.id.kxSecretKey };
    const bad = sealEnvelope({
      sender: hybrid,
      recipient: b.pub,
      id,
      plaintext: enc("x"),
      ts: NOW,
      list: LIST,
    });
    const replay = new MemoryReplayGuard();
    const opts = { self: b.id, sender: (d: string) => known.get(d), replay, now: NOW };
    expect(() => openEnvelope(bad, opts)).toThrow();
    expect(replay.has(id)).toBe(false);
  });
});

describe("identity", () => {
  it("serializes and parses back to the same keys", () => {
    const id = generateIdentity(newDeviceId());
    const back = parseIdentity(JSON.parse(JSON.stringify(serializeIdentity(id))));
    expect(back).toEqual(id);
  });

  it("refuses a malformed identity file", () => {
    expect(() => parseIdentity({ version: 1 })).toThrow();
    const f = serializeIdentity(generateIdentity(newDeviceId()));
    expect(() => parseIdentity({ ...f, kxSecretKey: "short" })).toThrow();
  });
});

describe("relay hello", () => {
  it("verifies for the right nonce only", () => {
    const id = generateIdentity(newDeviceId());
    const nonce = toBase64(new Uint8Array(32).fill(3));
    const hello = signRelayHello(id, nonce);
    expect(verifyRelayHello(hello, nonce)).toBe(true);
    expect(verifyRelayHello(hello, toBase64(new Uint8Array(32).fill(4)))).toBe(false);
    expect(verifyRelayHello({ ...hello, deviceId: newDeviceId() }, nonce)).toBe(false);
    const other = generateIdentity(newDeviceId());
    expect(
      verifyRelayHello({ ...hello, signingKey: toBase64(other.signingPublicKey) }, nonce),
    ).toBe(false);
  });
});
