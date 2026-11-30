import type { RelayHello } from "@conveno/protocol";
import { RELAY_FRAME_VERSION } from "@conveno/protocol";
import { encodeFields, fromBase64, toBase64 } from "./bytes.js";
import { type DeviceIdentity, sign, verify } from "./identity.js";

/** The bytes a device signs to answer the relay's challenge. */
function helloBytes(nonce: string, deviceId: string, signingKey: string): Uint8Array {
  return encodeFields("conveno/1 relay-hello", nonce, deviceId, signingKey);
}

/** Build the `hello` frame answering a relay `challenge` nonce. */
export function signRelayHello(id: DeviceIdentity, nonce: string): RelayHello {
  const signingKey = toBase64(id.signingPublicKey);
  const sig = sign(id.signingSecretKey, helloBytes(nonce, id.deviceId, signingKey));
  return {
    t: "hello",
    v: RELAY_FRAME_VERSION,
    deviceId: id.deviceId,
    signingKey,
    sig: toBase64(sig),
  };
}

/** Relay side: does `hello` prove possession of its signing key for this challenge nonce? */
export function verifyRelayHello(hello: RelayHello, nonce: string): boolean {
  try {
    return verify(
      fromBase64(hello.signingKey, 32),
      helloBytes(nonce, hello.deviceId, hello.signingKey),
      fromBase64(hello.sig, 64),
    );
  } catch {
    return false;
  }
}
