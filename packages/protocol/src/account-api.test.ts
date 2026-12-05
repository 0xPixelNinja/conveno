import { describe, expect, it } from "vitest";
import accountMe from "../fixtures/account-api/account-me.json" with { type: "json" };
import authToken from "../fixtures/account-api/auth-token.json" with { type: "json" };
import deviceBind from "../fixtures/account-api/device-bind.json" with { type: "json" };
import deviceCode from "../fixtures/account-api/device-code.json" with { type: "json" };
import deviceToken from "../fixtures/account-api/device-token.json" with { type: "json" };
import {
  ACCOUNT_FIXTURE_FILES,
  AccessTokenClaims,
  AccountFixtureFile,
  accountApiRequestSchemas,
  accountApiSchemas,
} from "./account-api.js";

const files: Record<(typeof ACCOUNT_FIXTURE_FILES)[number], unknown> = {
  "auth-token": authToken,
  "device-bind": deviceBind,
  "account-me": accountMe,
  "device-code": deviceCode,
  "device-token": deviceToken,
};
const load = (name: keyof typeof files): AccountFixtureFile =>
  AccountFixtureFile.parse(files[name]);

const claimsOf = (jwt: string): unknown =>
  JSON.parse(atob((jwt.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/")));

describe("account API fixtures", () => {
  for (const name of ACCOUNT_FIXTURE_FILES) {
    describe(name, () => {
      const file = load(name);

      it("has unique case names", () => {
        const names = file.cases.map((c) => c.name);
        expect(new Set(names).size).toBe(names.length);
      });

      for (const c of file.cases) {
        it(`${c.name}: request and response satisfy their schemas`, () => {
          expect(c.request.path).toBe(file.endpoint.split(" ").pop());
          expect(c.request.method).toBe(file.endpoint.split(" ")[0]);
          const reqSchema = (
            accountApiRequestSchemas as Record<
              string,
              { safeParse(v: unknown): { success: boolean } }
            >
          )[c.request.path];
          if (c.request.method === "POST")
            expect(reqSchema?.safeParse(c.request.body).success).toBe(true);
          const parsed = accountApiSchemas[c.response.schema].safeParse(c.response.body);
          expect(parsed.success).toBe(true);
          // An error status carries an error schema; a 200 never does.
          const isErrorSchema = ["ApiError", "AccountErrorBody", "DeviceTokenError"].includes(
            c.response.schema,
          );
          expect(isErrorSchema).toBe(c.response.status >= 400);
        });
      }
    });
  }

  it("every access token in a fixture carries exactly the documented claims", () => {
    const tokens = load("auth-token").cases.flatMap((c) =>
      c.response.status === 200 ? [(c.response.body as { token: string }).token] : [],
    );
    expect(tokens.length).toBeGreaterThan(1);
    for (const t of tokens) {
      const claims = claimsOf(t) as Record<string, unknown>;
      expect(AccessTokenClaims.safeParse(claims).success).toBe(true);
      expect(Object.keys(claims).every((k) => k in AccessTokenClaims.shape)).toBe(true);
      expect(claims.exp).toBe((claims.iat as number) + 900);
    }
    const plans = tokens.map((t) => (claimsOf(t) as { plan: string }).plan);
    expect(plans).toContain("free");
    expect(plans).toContain("pro");
  });

  it("covers the device flow errors the client must handle", () => {
    const errors = load("device-token").cases.map(
      (c) => (c.response.body as { error?: string }).error,
    );
    for (const e of ["authorization_pending", "slow_down", "access_denied", "expired_token"]) {
      expect(errors).toContain(e);
    }
  });
});
