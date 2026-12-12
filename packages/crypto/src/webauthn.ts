/**
 * Checks for WebAuthn data that goes into the device list: an approval passkey's assertion (a web
 * add) and its registration (setup). The relay and every device run the same code, so a list means
 * the same to all of them.
 *
 * Not checked, on purpose: the sign counter (synced passkeys report 0) and attestation (the setup
 * asks for none).
 */
import { ApproverAlg, DeviceId, type WebAssertion } from "@conveno/protocol";
import { p256 } from "@noble/curves/nist.js";
import { z } from "zod";
import {
  bytesEqual,
  CryptoError,
  concatBytes,
  encodeFields,
  fromBase64,
  sha256Bytes,
  toBase64,
} from "./bytes.js";
import { verify } from "./identity.js";

const B64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);

/** An approval passkey as the device list holds it. `publicKey` is the raw key, base64. */
export const Approver = z.object({
  /** A ULID from the same id space as device ids; never reused for a device. */
  approverId: DeviceId,
  name: z.string().min(1).max(64),
  /** base64url, as the browser reports it. */
  credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1023}$/),
  /** P-256 (`alg` -7): the 65-byte uncompressed point. Ed25519 (`alg` -8): 32 bytes. */
  publicKey: B64(100),
  alg: ApproverAlg,
  /** The relying party id the passkey is bound to. */
  rpId: z.string().min(1).max(253),
  /** The page origin that may ask it to sign. */
  origin: z.string().min(1).max(253),
});
export type Approver = z.infer<typeof Approver>;

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;

function bad(message: string): never {
  throw new CryptoError("bad_webauthn", message);
}

const b64url = (b: Uint8Array): string =>
  toBase64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Does `publicKey` hold a valid key of the approver's algorithm. Throws if not. */
export function checkApproverKey(a: Pick<Approver, "alg" | "publicKey" | "rpId" | "origin">): void {
  let key: Uint8Array;
  try {
    key = fromBase64(a.publicKey);
  } catch {
    bad("The approver key is not base64.");
  }
  if (a.alg === -7) {
    if (key.length !== 65 || key[0] !== 4) bad("The approver key is not a P-256 point.");
    try {
      p256.Point.fromBytes(key).assertValidity();
    } catch {
      bad("The approver key is not on the P-256 curve.");
    }
  } else if (key.length !== 32) {
    bad("The approver key is not an Ed25519 key.");
  }
  const u = URL.canParse(a.origin) ? new URL(a.origin) : undefined;
  if (!u || u.origin !== a.origin || u.protocol !== "https:")
    bad("The approver origin is not https.");
  const host = u.hostname;
  if (host !== a.rpId && !host.endsWith(`.${a.rpId}`)) {
    bad("The approver origin is outside its relying party id.");
  }
}

function clientData(json: Uint8Array): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(json));
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      return v as Record<string, unknown>;
    }
  } catch {}
  return bad("clientDataJSON is not an object.");
}

function checkClient(json: Uint8Array, type: string, challenge: Uint8Array, origin: string): void {
  const c = clientData(json);
  if (c.type !== type) bad(`clientDataJSON type is not ${type}.`);
  if (c.challenge !== b64url(challenge)) bad("The challenge is for something else.");
  if (c.origin !== origin) bad("The origin is not the approver's origin.");
  if (c.crossOrigin !== undefined && c.crossOrigin !== false) bad("The page was cross-origin.");
}

function checkAuthData(auth: Uint8Array, rpId: string, atRequired: boolean): void {
  if (auth.length < 37) bad("authenticatorData is too short.");
  if (!bytesEqual(auth.subarray(0, 32), sha256Bytes(new TextEncoder().encode(rpId)))) {
    bad("The relying party id hash is wrong.");
  }
  const flags = auth[32] as number;
  if (!(flags & FLAG_UP)) bad("The user was not present.");
  if (!(flags & FLAG_UV)) bad("The user was not verified.");
  if (atRequired && !(flags & FLAG_AT)) bad("There is no credential in the registration data.");
}

/**
 * Verify an assertion over `challenge` by `approver`: client data (type, challenge, origin, not
 * cross-origin), relying party id hash, user present and verified, and the signature over
 * `authenticatorData || SHA-256(clientDataJSON)` (ECDSA P-256 with a DER signature, or Ed25519).
 * Throws CryptoError `bad_webauthn` on any defect.
 */
export function verifyAssertion(
  approver: Pick<Approver, "alg" | "publicKey" | "rpId" | "origin">,
  challenge: Uint8Array,
  assertion: WebAssertion,
): void {
  let auth: Uint8Array;
  let json: Uint8Array;
  let sig: Uint8Array;
  let key: Uint8Array;
  try {
    auth = fromBase64(assertion.authenticatorData);
    json = fromBase64(assertion.clientDataJSON);
    sig = fromBase64(assertion.signature);
    key = fromBase64(approver.publicKey);
  } catch {
    bad("The assertion is not base64.");
  }
  checkClient(json, "webauthn.get", challenge, approver.origin);
  checkAuthData(auth, approver.rpId, false);
  const signed = concatBytes(auth, sha256Bytes(json));
  let ok = false;
  try {
    ok =
      approver.alg === -7
        ? p256.verify(sig, signed, key, { format: "der", lowS: true })
        : verify(key, signed, sig);
  } catch {}
  if (!ok) bad("The assertion signature is not valid.");
}

/** The challenge a web add is signed over: `SHA-256(enc("conveno/1 web-approve", P))`. */
export function webApproveChallenge(payload: Uint8Array): Uint8Array {
  return sha256Bytes(encodeFields("conveno/1 web-approve", payload));
}

/** The challenge the setup page signs for a setup ticket. */
export function approverSetupChallenge(ticket: string): Uint8Array {
  return sha256Bytes(encodeFields("conveno/1 approver-setup", ticket));
}

export interface ApproverRegistration {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  alg: Approver["alg"];
}

/** `SHA-256("conveno/1 web-approve-code", challenge)`: six digits both screens show, "123 456". */
export function webApproveCode(challenge: Uint8Array): string {
  const h = sha256Bytes(encodeFields("conveno/1 web-approve-code", challenge));
  const n = new DataView(h.buffer, h.byteOffset, 4).getUint32(0) % 1_000_000;
  const d = String(n).padStart(6, "0");
  return `${d.slice(0, 3)} ${d.slice(3)}`;
}

/** The COSE key at `at` in the attested data: small integers and byte strings only. */
function coseKey(auth: Uint8Array, at: number): Map<number, number | Uint8Array> {
  let i = at;
  const head = (): [number, number] => {
    const b = auth[i++];
    if (b === undefined) bad("The credential key is cut off.");
    const info = b & 31;
    if (info < 24) return [b >> 5, info];
    if (info === 24 && i < auth.length) return [b >> 5, auth[i++] as number];
    return bad("The credential key is not a plain COSE key.");
  };
  const [major, count] = head();
  if (major !== 5) bad("The credential key is not a COSE key.");
  const out = new Map<number, number | Uint8Array>();
  for (let n = 0; n < count; n++) {
    const [km, kv] = head();
    if (km > 1) bad("The credential key is not a plain COSE key.");
    const key = km === 0 ? kv : -1 - kv;
    const [vm, vv] = head();
    if (vm === 2) {
      if (i + vv > auth.length) bad("The credential key is cut off.");
      out.set(key, auth.subarray(i, i + vv));
      i += vv;
    } else if (vm <= 1) {
      out.set(key, vm === 0 ? vv : -1 - vv);
    } else bad("The credential key is not a plain COSE key.");
  }
  return out;
}

/**
 * Check what the setup page returns for `ticket`: `webauthn.create` client data with the ticket's
 * challenge and the expected origin, the relying party id hash, user present and verified, the
 * credential id inside the attestation data being the one reported, and the credential's public
 * key and algorithm there being the reported ones. Throws `bad_webauthn`.
 */
export function verifyRegistration(
  o: { ticket: string; rpId: string; origin: string },
  r: ApproverRegistration,
): void {
  let auth: Uint8Array;
  let json: Uint8Array;
  let key: Uint8Array;
  try {
    auth = fromBase64(r.authenticatorData);
    json = fromBase64(r.clientDataJSON);
    key = fromBase64(r.publicKey);
  } catch {
    bad("The registration is not base64.");
  }
  checkClient(json, "webauthn.create", approverSetupChallenge(o.ticket), o.origin);
  checkAuthData(auth, o.rpId, true);
  // rpIdHash (32) flags (1) counter (4) aaguid (16) credentialIdLength (2) credentialId
  if (auth.length < 55) bad("The registration data is too short.");
  const len = ((auth[53] as number) << 8) | (auth[54] as number);
  const id = auth.subarray(55, 55 + len);
  if (id.length !== len || b64url(id) !== r.credentialId) {
    bad("The credential id differs from the registration data.");
  }
  const cose = coseKey(auth, 55 + len);
  const x = cose.get(-2);
  const y = cose.get(-3);
  const want = (kty: number, alg: number, crv: number) =>
    cose.get(1) === kty && cose.get(3) === alg && cose.get(-1) === crv && r.alg === alg;
  const same =
    r.alg === -7
      ? want(2, -7, 1) &&
        x instanceof Uint8Array &&
        y instanceof Uint8Array &&
        x.length === 32 &&
        y.length === 32 &&
        bytesEqual(key, concatBytes(Uint8Array.of(4), x, y))
      : want(1, -8, 6) && x instanceof Uint8Array && x.length === 32 && bytesEqual(key, x);
  if (!same) bad("The credential key differs from the registration data.");
}
