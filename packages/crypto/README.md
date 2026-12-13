# @conveno/crypto

End-to-end encryption for the relay: device identity, sealed envelopes, the signed device list and
device linking. Pure TypeScript on the audited [@noble](https://paulmillr.com/noble/) libraries
(`@noble/curves`, `@noble/ciphers`, `@noble/hashes`, pinned to exact versions). No primitive is
implemented here. Private workspace package, bundled into `@conveno/cli` and the relay.

| Piece | Construction |
|---|---|
| Device identity | An Ed25519 signing key (RFC 8032) and a separate X25519 key (RFC 7748). The daemon stores them in `<data dir>/device-key.json`, mode 0600. |
| Envelopes | HPKE (RFC 9180) auth mode, DHKEM(X25519, HKDF-SHA256) + HKDF-SHA256 + ChaCha20Poly1305, the header as AAD, plus an Ed25519 signature over header and ciphertext. Replay: a 7-day + 1-hour window and a durable set of seen ids. |
| Device list | An append-only hash chain of `add`, `revoke`, `approver` and `rename` entries, each signed by an active member (Keybase sigchain style), with at most 256 adds and no cap on revokes. The relay stores the list and accepts only strict extensions (`isExtension`), so it has one history; a device adopts only a list that extends its own. Each envelope header carries the sender's list head and length (`chainHead`), and a receiver checks it against its own list (`headMatches`) to detect a relay that shows devices different lists. |
| Pairing | Commit-then-reveal short authentication string (ZRTP, RFC 6189 section 4.4.1): one 8-digit number from the transcript hash, which both devices show (`compareSas`); the owner confirms it with a yes on each side. Then key confirmation by signature. |

All signed and hashed data uses one encoding: each field is a 4-byte big-endian length followed by
its bytes, with a domain-separation string as the first field.

`hpke.ts` follows RFC 9180 section 4 to 5.2 for that one suite. Its tests check it against the RFC's
test vectors (Appendix A.2, modes base and auth, from the CFRG `test-vectors.json`), and against
hpke-js (`@hpke/core`, a test-only dependency) in auth mode in both directions. The primitives
are also checked against RFC 8032 section 7.1 and RFC 7748 section 6.1.

Why HPKE on noble and not an HPKE package: the maintained pure-TS HPKE implementation (`hpke-js`)
carries its own copies of the primitives, which are not covered by the noble audits. Wiring the
audited primitives as the RFC says, and proving it with the RFC's vectors, keeps the audited code
path. Why a signature on top of HPKE auth mode: auth mode does not resist key-compromise
impersonation (RFC 9180 section 9.1.1), and the signature ties each envelope to the signing key in
the device list.

The details and the threat model are in `packages/protocol/PROTOCOL.md` section 6 and `SECURITY.md`.
