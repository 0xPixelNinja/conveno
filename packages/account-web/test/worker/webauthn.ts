import { BASE, testEnv } from "./helpers.ts";

/**
 * A software passkey for the tests: an ES256 key pair stored as a passkey row, which answers a
 * WebAuthn authentication challenge the way a browser and authenticator would
 * (https://www.w3.org/TR/webauthn-3/#sctn-op-get-assertion).
 */

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const sha256 = async (b: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));

/** An ASN.1 INTEGER, as DER: no leading zero bytes, one added if the high bit is set. */
function derInt(b: Uint8Array): number[] {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i += 1;
  const v = [...b.slice(i)];
  if ((v[0] ?? 0) & 0x80) v.unshift(0);
  return [0x02, v.length, ...v];
}

export async function softPasskey(userId: string, id: string) {
  const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  // COSE_Key (RFC 9053): kty EC2, alg ES256, crv P-256, x, y.
  const cose = new Uint8Array([
    0xa5,
    ...[0x01, 0x02],
    ...[0x03, 0x26],
    ...[0x20, 0x01],
    ...[0x21, 0x58, 0x20, ...raw.slice(1, 33)],
    ...[0x22, 0x58, 0x20, ...raw.slice(33, 65)],
  ]);
  const credentialId = b64url(crypto.getRandomValues(new Uint8Array(16)));
  await testEnv.DB.prepare(
    `INSERT INTO passkey (id, name, "publicKey", "userId", "credentialID", counter, "deviceType", "backedUp", "createdAt")
     VALUES (?, 'soft', ?, ?, ?, 0, 'singleDevice', 0, '2026-11-01T00:00:00.000Z')`,
  )
    .bind(id, btoa(String.fromCharCode(...cose)), userId, credentialId)
    .run();

  let counter = 0;
  return {
    credentialId,
    /** The `response` a browser posts to /passkey/verify-authentication for `challenge`. */
    async assert(challenge: string) {
      counter += 1;
      const clientData = new TextEncoder().encode(
        JSON.stringify({ type: "webauthn.get", challenge, origin: BASE, crossOrigin: false }),
      );
      const authData = new Uint8Array([
        ...(await sha256(new TextEncoder().encode(testEnv.WEBAUTHN_RP_ID))),
        0x05, // user present, user verified
        0,
        0,
        0,
        counter,
      ]);
      const signed = new Uint8Array([...authData, ...(await sha256(clientData))]);
      const sig = new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, signed),
      );
      const body = [...derInt(sig.slice(0, 32)), ...derInt(sig.slice(32))];
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: b64url(clientData),
          authenticatorData: b64url(authData),
          signature: b64url(new Uint8Array([0x30, body.length, ...body])),
        },
        clientExtensionResults: {},
      };
    },
  };
}
