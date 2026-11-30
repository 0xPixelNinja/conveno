// Cross-check against hpke-js (https://github.com/dajiaji/hpke-js), an independent RFC 9180
// implementation: seal with ours and open with theirs, and the reverse, in auth mode with the
// suite the envelopes use. hpke-js is a test-only dependency.
import { Chacha20Poly1305 } from "@hpke/chacha20poly1305";
import { CipherSuite, DhkemX25519HkdfSha256, HkdfSha256 } from "@hpke/core";
import { describe, expect, it } from "vitest";
import { generateKeyPair, HPKE_MODE_AUTH, setupRecipient, setupSender } from "./hpke.js";

const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Chacha20Poly1305(),
});
const enc = (s: string) => new TextEncoder().encode(s);
const info = enc("conveno/1 envelope");
const aad = enc("header bytes");
const pub = (b: Uint8Array) => suite.kem.importKey("raw", b, true);
const priv = (b: Uint8Array) => suite.kem.importKey("raw", b, false);

describe("HPKE auth mode interoperates with hpke-js", () => {
  it("ours seals, hpke-js opens", async () => {
    const r = generateKeyPair();
    const s = generateKeyPair();
    const { enc: e, ctx } = setupSender({
      mode: HPKE_MODE_AUTH,
      pkR: r.publicKey,
      skS: s.secretKey,
      info,
    });
    const ct = ctx.seal(aad, enc("from conveno"));
    const pt = await suite.open(
      {
        recipientKey: await priv(r.secretKey),
        senderPublicKey: await pub(s.publicKey),
        enc: e,
        info,
      },
      ct,
      aad,
    );
    expect(new TextDecoder().decode(pt)).toBe("from conveno");
  });

  it("hpke-js seals, ours opens", async () => {
    const r = generateKeyPair();
    const s = generateKeyPair();
    const sealed = await suite.seal(
      {
        recipientPublicKey: await pub(r.publicKey),
        senderKey: { privateKey: await priv(s.secretKey), publicKey: await pub(s.publicKey) },
        info,
      },
      enc("from hpke-js"),
      aad,
    );
    const ctx = setupRecipient({
      mode: HPKE_MODE_AUTH,
      enc: new Uint8Array(sealed.enc),
      skR: r.secretKey,
      pkS: s.publicKey,
      info,
    });
    expect(new TextDecoder().decode(ctx.open(aad, new Uint8Array(sealed.ct)))).toBe("from hpke-js");
  });

  it("hpke-js refuses ours with the wrong sender key", async () => {
    const r = generateKeyPair();
    const s = generateKeyPair();
    const other = generateKeyPair();
    const { enc: e, ctx } = setupSender({
      mode: HPKE_MODE_AUTH,
      pkR: r.publicKey,
      skS: s.secretKey,
      info,
    });
    const ct = ctx.seal(aad, enc("x"));
    await expect(
      suite.open(
        {
          recipientKey: await priv(r.secretKey),
          senderPublicKey: await pub(other.publicKey),
          enc: e,
          info,
        },
        ct,
        aad,
      ),
    ).rejects.toThrow();
  });
});
