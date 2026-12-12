import { describe, expect, it } from "vitest";
import accountMe from "../fixtures/account-api/account-me.json" with { type: "json" };
import approverSetup from "../fixtures/account-api/approver-setup.json" with { type: "json" };
import authToken from "../fixtures/account-api/auth-token.json" with { type: "json" };
import deviceBind from "../fixtures/account-api/device-bind.json" with { type: "json" };
import deviceCode from "../fixtures/account-api/device-code.json" with { type: "json" };
import deviceLinkRequest from "../fixtures/account-api/device-link-request.json" with {
  type: "json",
};
import deviceToken from "../fixtures/account-api/device-token.json" with { type: "json" };
import {
  ACCOUNT_FIXTURE_FILES,
  AccessTokenClaims,
  AccountFixtureFile,
  APPROVER_SETUP_TICKET_HEADER,
  ApproverSetupTicket,
  accountApiQuerySchemas,
  accountApiRequestSchemas,
  accountApiSchemas,
  DEVICE_PLATFORMS,
  DeviceName,
  DevicePlatform,
} from "./account-api.js";

const files: Record<(typeof ACCOUNT_FIXTURE_FILES)[number], unknown> = {
  "auth-token": authToken,
  "device-bind": deviceBind,
  "account-me": accountMe,
  "device-code": deviceCode,
  "device-token": deviceToken,
  "device-link-request": deviceLinkRequest,
  "approver-setup": approverSetup,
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
          const at = file.endpoint.lastIndexOf(" ");
          expect(c.request.path).toBe(file.endpoint.slice(at + 1));
          expect(file.endpoint.slice(0, at).split(", ")).toContain(c.request.method);
          const reqSchema = (
            accountApiRequestSchemas as Record<
              string,
              { safeParse(v: unknown): { success: boolean } }
            >
          )[c.request.path];
          if (c.request.method === "POST")
            expect(reqSchema?.safeParse(c.request.body).success).toBe(true);
          if (c.request.query) {
            const querySchema = (
              accountApiQuerySchemas as Record<
                string,
                { safeParse(v: unknown): { success: boolean } }
              >
            )[c.request.path];
            expect(querySchema?.safeParse(c.request.query).success).toBe(true);
          }
          const ticket = c.request.headers?.[APPROVER_SETUP_TICKET_HEADER];
          if (ticket !== undefined)
            expect(ApproverSetupTicket.safeParse(ticket).success).toBe(true);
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

describe("device details", () => {
  it("accepts names like the device list's, and refuses empty, long or control characters", () => {
    expect(DeviceName.safeParse("Work laptop").success).toBe(true);
    expect(DeviceName.safeParse("Ordinateur de Zoé").success).toBe(true);
    expect(DeviceName.safeParse("x".repeat(64)).success).toBe(true);
    expect(DeviceName.safeParse("").success).toBe(false);
    expect(DeviceName.safeParse("x".repeat(65)).success).toBe(false);
    expect(DeviceName.safeParse("bad\nname").success).toBe(false);
  });

  it("knows exactly three platforms", () => {
    expect(DEVICE_PLATFORMS).toEqual(["macos", "linux", "windows"]);
    expect(DevicePlatform.safeParse("darwin").success).toBe(false);
  });
});
