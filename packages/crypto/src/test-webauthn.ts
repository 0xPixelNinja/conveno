/** A software authenticator for tests: builds the bytes a browser passkey would return. */
import { newDeviceId, type WebAssertion } from "@conveno/protocol";
import { ed25519 } from "@noble/curves/ed25519.js";
import { p256 } from "@noble/curves/nist.js";
import { concatBytes, sha256Bytes, toBase64 } from "./bytes.js";
import type { Approver } from "./webauthn.js";
import { approverSetupChallenge } from "./webauthn.js";

export const RP_ID = "approve.example";
export const ORIGIN = "https://approve.example";

export const b64url = (b: Uint8Array): string =>
  toBase64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export interface AssertOptions {
  rpId?: string;
  origin?: string;
  type?: string;
  flags?: number;
  crossOrigin?: boolean;
}

export interface SoftApprover {
  approver: Approver;
  assert(challenge: Uint8Array, o?: AssertOptions): WebAssertion;
  register(
    ticket: string,
    o?: AssertOptions & { credentialId?: string },
  ): {
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    publicKey: string;
    alg: -7 | -8;
  };
}

const utf8 = (s: string) => new TextEncoder().encode(s);

function authData(rpId: string, flags: number, tail: Uint8Array = new Uint8Array()): Uint8Array {
  return concatBytes(sha256Bytes(utf8(rpId)), Uint8Array.of(flags), new Uint8Array(4), tail);
}

export function softApprover(alg: -7 | -8, name = "Phone"): SoftApprover {
  const secret = alg === -7 ? p256.keygen().secretKey : ed25519.keygen().secretKey;
  const publicKey = alg === -7 ? p256.getPublicKey(secret, false) : ed25519.getPublicKey(secret);
  const cose =
    alg === -7
      ? concatBytes(
          Uint8Array.of(0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32),
          publicKey.subarray(1, 33),
          Uint8Array.of(0x22, 0x58, 32),
          publicKey.subarray(33),
        )
      : concatBytes(Uint8Array.of(0xa4, 1, 1, 3, 0x27, 0x20, 6, 0x21, 0x58, 32), publicKey);
  const credId = crypto.getRandomValues(new Uint8Array(16));
  const approver: Approver = {
    approverId: newDeviceId(),
    name,
    credentialId: b64url(credId),
    publicKey: toBase64(publicKey),
    alg,
    rpId: RP_ID,
    origin: ORIGIN,
  };
  return {
    approver,
    assert(challenge, o = {}) {
      const auth = authData(o.rpId ?? RP_ID, o.flags ?? 0x05);
      const json = utf8(
        JSON.stringify({
          type: o.type ?? "webauthn.get",
          challenge: b64url(challenge),
          origin: o.origin ?? ORIGIN,
          crossOrigin: o.crossOrigin ?? false,
        }),
      );
      const signed = concatBytes(auth, sha256Bytes(json));
      const sig =
        alg === -7
          ? p256.sign(signed, secret, { format: "der", lowS: true })
          : ed25519.sign(signed, secret);
      return {
        authenticatorData: toBase64(auth),
        clientDataJSON: toBase64(json),
        signature: toBase64(sig),
      };
    },
    register(ticket, o = {}) {
      const id = o.credentialId ?? approver.credentialId;
      const idBytes = Uint8Array.from(atob(`${id.replace(/-/g, "+").replace(/_/g, "/")}==`), (c) =>
        c.charCodeAt(0),
      );
      const attested = concatBytes(
        new Uint8Array(16),
        Uint8Array.of(idBytes.length >> 8, idBytes.length & 255),
        idBytes,
        cose,
      );
      const auth = authData(o.rpId ?? RP_ID, o.flags ?? 0x45, attested);
      const json = utf8(
        JSON.stringify({
          type: o.type ?? "webauthn.create",
          challenge: b64url(approverSetupChallenge(ticket)),
          origin: o.origin ?? ORIGIN,
        }),
      );
      return {
        credentialId: approver.credentialId,
        clientDataJSON: toBase64(json),
        authenticatorData: toBase64(auth),
        publicKey: approver.publicKey,
        alg,
      };
    },
  };
}
