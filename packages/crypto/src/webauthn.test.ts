import { describe, expect, it } from "vitest";
import { sha256Bytes } from "./bytes.js";
import { ORIGIN, RP_ID, softApprover } from "./test-webauthn.js";
import {
  approverSetupChallenge,
  checkApproverKey,
  verifyAssertion,
  verifyRegistration,
  webApproveChallenge,
} from "./webauthn.js";

const challenge = webApproveChallenge(new TextEncoder().encode("payload"));

describe("assertions", () => {
  for (const alg of [-7, -8] as const) {
    it(`verify for alg ${alg}`, () => {
      const k = softApprover(alg);
      expect(() => verifyAssertion(k.approver, challenge, k.assert(challenge))).not.toThrow();
    });
  }

  it("refuse each broken part", () => {
    const k = softApprover(-7);
    const other = softApprover(-7);
    const ok = k.assert(challenge);
    const cases: [string, Parameters<typeof verifyAssertion>, RegExp][] = [
      ["another challenge", [k.approver, sha256Bytes(challenge), ok], /challenge/],
      ["another key", [other.approver, challenge, ok], /signature/],
      ["wrong algorithm", [{ ...k.approver, alg: -8 }, challenge, ok], /signature/],
      [
        "origin",
        [k.approver, challenge, k.assert(challenge, { origin: "https://x.example" })],
        /origin/,
      ],
      [
        "rpId",
        [k.approver, challenge, k.assert(challenge, { rpId: "x.example" })],
        /relying party/,
      ],
      ["no UV", [k.approver, challenge, k.assert(challenge, { flags: 0x01 })], /not verified/],
      ["no UP", [k.approver, challenge, k.assert(challenge, { flags: 0x04 })], /not present/],
      ["type", [k.approver, challenge, k.assert(challenge, { type: "webauthn.create" })], /type/],
      [
        "crossOrigin",
        [k.approver, challenge, k.assert(challenge, { crossOrigin: true })],
        /cross-origin/,
      ],
      [
        "tampered data",
        [
          k.approver,
          challenge,
          { ...ok, authenticatorData: k.assert(challenge, { flags: 0x0d }).authenticatorData },
        ],
        /signature/,
      ],
      ["not base64", [k.approver, challenge, { ...ok, signature: "***" }], /base64/],
    ];
    for (const [what, args, why] of cases) {
      expect(() => verifyAssertion(...args), what).toThrow(why);
    }
  });

  it("refuse a signature that is not DER or is cut short", () => {
    const k = softApprover(-7);
    const ok = k.assert(challenge);
    const short = btoa(atob(ok.signature).slice(0, 20));
    expect(() => verifyAssertion(k.approver, challenge, { ...ok, signature: short })).toThrow(
      /signature/,
    );
  });
});

describe("approver keys", () => {
  it("accept both algorithms and refuse a key of the wrong shape or an origin outside the rpId", () => {
    expect(() => checkApproverKey(softApprover(-7).approver)).not.toThrow();
    expect(() => checkApproverKey(softApprover(-8).approver)).not.toThrow();
    const p = softApprover(-7).approver;
    expect(() =>
      checkApproverKey({ ...p, publicKey: softApprover(-8).approver.publicKey }),
    ).toThrow(/P-256/);
    const point = atob(p.publicKey);
    const offCurve = btoa(point.slice(0, 64) + String.fromCharCode(point.charCodeAt(64) ^ 1));
    expect(() => checkApproverKey({ ...p, publicKey: offCurve })).toThrow(/curve/);
    expect(() => checkApproverKey({ ...p, origin: "http://approve.example" })).toThrow(/https/);
    expect(() => checkApproverKey({ ...p, origin: "https://approve.example.evil.test" })).toThrow(
      /outside/,
    );
    expect(() => checkApproverKey({ ...p, origin: "https://sub.approve.example" })).not.toThrow();
  });
});

describe("registration", () => {
  const o = { ticket: "t-1", rpId: RP_ID, origin: ORIGIN };

  it("accepts a good one and refuses each broken part", () => {
    const k = softApprover(-8);
    expect(() => verifyRegistration(o, k.register("t-1"))).not.toThrow();
    const cases: [string, ReturnType<typeof k.register>, RegExp][] = [
      ["ticket", k.register("t-2"), /challenge/],
      ["type", k.register("t-1", { type: "webauthn.get" }), /type/],
      ["origin", k.register("t-1", { origin: "https://x.example" }), /origin/],
      ["rpId", k.register("t-1", { rpId: "x.example" }), /relying party/],
      ["no UV", k.register("t-1", { flags: 0x41 }), /not verified/],
      ["no credential", k.register("t-1", { flags: 0x05 }), /no credential/],
      [
        "credential id",
        k.register("t-1", { credentialId: "AAAAAAAAAAAAAAAAAAAAAA" }),
        /credential id/,
      ],
    ];
    for (const [what, r, why] of cases) expect(() => verifyRegistration(o, r), what).toThrow(why);
  });

  it("uses a challenge that differs from a web approval's", () => {
    expect(approverSetupChallenge("x")).not.toEqual(
      webApproveChallenge(new TextEncoder().encode("x")),
    );
  });
});
