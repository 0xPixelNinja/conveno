import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { bytesToHex, concatBytes, hexToBytes, i2osp, utf8ToBytes } from "./bytes.js";
import vectors from "./fixtures/rfc9180-a2.json" with { type: "json" };
import {
  generateKeyPair,
  HPKE_MODE_AUTH,
  HPKE_MODE_BASE,
  type HpkeMode,
  setupRecipient,
  setupSender,
  type X25519KeyPair,
} from "./hpke.js";

/** RFC 9180 section 7.1.3: DeriveKeyPair for X25519, written out from the RFC for the vectors. */
function deriveKeyPair(ikm: Uint8Array): X25519KeyPair {
  const suite = concatBytes(utf8ToBytes("KEM"), i2osp(0x0020, 2));
  const hpkeV1 = utf8ToBytes("HPKE-v1");
  const prk = extract(
    sha256,
    concatBytes(hpkeV1, suite, utf8ToBytes("dkp_prk"), ikm),
    new Uint8Array(0),
  );
  const info = concatBytes(i2osp(32, 2), hpkeV1, suite, utf8ToBytes("sk"));
  const secretKey = expand(sha256, prk, info, 32);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

// RFC 9180 Appendix A.2: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, ChaCha20Poly1305, modes base
// and auth, first three encryptions each, taken from the CFRG test-vectors.json
// (https://github.com/cfrg/draft-irtf-cfrg-hpke/blob/master/test-vectors.json).
interface Vector {
  mode: number;
  info: string;
  ikmE: string;
  ikmR: string;
  ikmS?: string;
  skEm: string;
  pkEm: string;
  skRm: string;
  pkRm: string;
  skSm?: string;
  pkSm?: string;
  enc: string;
  shared_secret: string;
  key: string;
  base_nonce: string;
  exporter_secret: string;
  encryptions: { aad: string; ct: string; nonce: string; pt: string }[];
}

const h = hexToBytes;

describe("HPKE known-answer tests (RFC 9180 A.2)", () => {
  const list = vectors as Vector[];
  it("has the base and auth vectors", () => {
    expect(list.map((v) => v.mode).sort()).toEqual([HPKE_MODE_BASE, HPKE_MODE_AUTH]);
  });

  for (const v of list) {
    const mode = v.mode as HpkeMode;
    it(`mode ${mode}: DeriveKeyPair, Encap, KeySchedule, Seal and Open match`, () => {
      const e = deriveKeyPair(h(v.ikmE));
      const r = deriveKeyPair(h(v.ikmR));
      expect(bytesToHex(e.secretKey)).toBe(v.skEm);
      expect(bytesToHex(e.publicKey)).toBe(v.pkEm);
      expect(bytesToHex(r.secretKey)).toBe(v.skRm);
      expect(bytesToHex(r.publicKey)).toBe(v.pkRm);
      const s = v.ikmS ? deriveKeyPair(h(v.ikmS)) : undefined;
      if (s) {
        expect(bytesToHex(s.secretKey)).toBe(v.skSm);
        expect(bytesToHex(s.publicKey)).toBe(v.pkSm);
      }
      const { enc, ctx } = setupSender({
        mode,
        pkR: r.publicKey,
        info: h(v.info),
        ...(s ? { skS: s.secretKey } : {}),
        ephemeral: e,
      });
      expect(bytesToHex(enc)).toBe(v.enc);
      expect(bytesToHex(ctx.sharedSecret)).toBe(v.shared_secret);
      expect(bytesToHex(ctx.schedule.key)).toBe(v.key);
      expect(bytesToHex(ctx.schedule.baseNonce)).toBe(v.base_nonce);
      expect(bytesToHex(ctx.schedule.exporterSecret)).toBe(v.exporter_secret);
      for (const x of v.encryptions) {
        expect(bytesToHex(ctx.seal(h(x.aad), h(x.pt)))).toBe(x.ct);
      }

      const rctx = setupRecipient({
        mode,
        enc,
        skR: r.secretKey,
        info: h(v.info),
        ...(s ? { pkS: s.publicKey } : {}),
      });
      for (const x of v.encryptions) {
        expect(bytesToHex(rctx.open(h(x.aad), h(x.ct)))).toBe(x.pt);
      }
    });
  }

  it("auth mode does not open with the wrong sender key", () => {
    const r = generateKeyPair();
    const s = generateKeyPair();
    const other = generateKeyPair();
    const info = new Uint8Array([1]);
    const { enc, ctx } = setupSender({
      mode: HPKE_MODE_AUTH,
      pkR: r.publicKey,
      skS: s.secretKey,
      info,
    });
    const ct = ctx.seal(new Uint8Array(), new Uint8Array([42]));
    const wrong = setupRecipient({
      mode: HPKE_MODE_AUTH,
      enc,
      skR: r.secretKey,
      pkS: other.publicKey,
      info,
    });
    expect(() => wrong.open(new Uint8Array(), ct)).toThrow(/could not be decrypted/);
  });

  it("refuses a low-order (all-zero) public key", () => {
    expect(() =>
      setupSender({ mode: HPKE_MODE_BASE, pkR: new Uint8Array(32), info: new Uint8Array() }),
    ).toThrow(/Invalid X25519/);
  });
});

describe("primitive known-answer tests", () => {
  it("Ed25519, RFC 8032 section 7.1 TEST 1", () => {
    const sk = h("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    expect(bytesToHex(ed25519.getPublicKey(sk))).toBe(
      "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    );
    expect(bytesToHex(ed25519.sign(new Uint8Array(), sk))).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    );
  });

  it("X25519, RFC 7748 section 6.1", () => {
    const a = h("77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a");
    const bPub = h("de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f");
    expect(bytesToHex(x25519.getSharedSecret(a, bPub))).toBe(
      "4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742",
    );
  });
});
