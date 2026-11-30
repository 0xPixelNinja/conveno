// Creates Conveno's Stripe product, its two prices and its Customer Portal configuration.
// Safe to run again: it finds what it made before and creates only what is missing.
//
//   STRIPE_SECRET_KEY=<restricted test-mode key> pnpm --filter @conveno/account-web stripe:setup
//
// Optional: STRIPE_PORTAL_CONFIG_ID to update the portal configuration made by an earlier run.
// A live-mode key is refused unless you pass --live. See README.md for the key's permissions.
import Stripe from "stripe";
import { ensureCatalog, ensurePortalConfiguration } from "../src/stripe-catalog.ts";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("Set STRIPE_SECRET_KEY to a restricted Stripe key. See README.md.");
  process.exit(2);
}
const live = /^(sk|rk)_live_/.test(key);
if (live && !process.argv.includes("--live")) {
  console.error("This is a live-mode key. Conveno is in test mode for now. Pass --live to go on.");
  process.exit(2);
}

const stripe = new Stripe(key, { appInfo: { name: "conveno-stripe-setup" } });
const catalog = await ensureCatalog(stripe);
for (const line of catalog.actions) console.log(line);

const portal = await ensurePortalConfiguration(
  stripe,
  catalog,
  process.env.STRIPE_PORTAL_CONFIG_ID || undefined,
);
console.log(portal.action);

console.log(`\nMode: ${live ? "live" : "test"}`);
console.log(`Product: ${catalog.productId}`);
for (const [lookupKey, id] of Object.entries(catalog.prices))
  console.log(`Price ${lookupKey}: ${id}`);
console.log(`\nSet this in wrangler.jsonc "vars" (it is not a secret):`);
console.log(`  "STRIPE_PORTAL_CONFIG_ID": "${portal.id}"`);
