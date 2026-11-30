/** Bindings, variables and secrets of the account Worker. See README.md for each one. */
export interface Env {
  DB: D1Database;
  /**
   * The relay's AccountAdmin entrypoint (a service binding, see wrangler.jsonc). Typed optional
   * so a missing binding is handled: "reset devices" and account deletion then refuse to run.
   */
  RELAY?: {
    /**
     * Forget the account's devices and refuse tokens with a relay epoch below `epoch`. Returns
     * the relay's time of the reset, in Unix milliseconds.
     */
    resetAccount(accountId: string, epoch: number): Promise<number>;
    deleteAccount(accountId: string): Promise<void>;
    /** Refuse tokens with a relay epoch below `epoch`, and close connections that have one. */
    raiseEpoch(accountId: string, epoch: number): Promise<void>;
  };

  // Variables (wrangler.jsonc `vars`).
  /** Public origin of this Worker. Better Auth builds callback and cookie settings from it. */
  BASE_URL: string;
  /** WebAuthn relying party id. Must be the registrable domain the passkeys work across. */
  WEBAUTHN_RP_ID: string;
  /** Stripe customer portal configuration made by `pnpm stripe:setup`. Optional. */
  STRIPE_PORTAL_CONFIG_ID?: string;

  /** "off" leaves out the terms checkbox at Checkout, for when no Terms URL is saved in Stripe yet. */
  STRIPE_TERMS_CONSENT?: string;

  // Secrets (`wrangler secret put`).
  BETTER_AUTH_SECRET: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  /** Resend API key. Unset: no email is sent and the outbox keeps its rows (src/email.ts). */
  RESEND_API_KEY?: string;
  /** The From address, for example `Conveno <noreply@conveno.dev>`. A domain verified in Resend. */
  RESEND_FROM?: string;
}
