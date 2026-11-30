// What Conveno puts in Stripe, and the code that puts it there without touching anything else.
//
// The Stripe account is shared with another brand, so this file never lists products, customers
// or portal configurations. It reads and writes objects by an id or a lookup key it owns:
//   - the product with the id `conveno_pro`
//   - prices found by their own lookup keys (a lookup key filter returns only those prices)
//   - one portal configuration, by the id saved in STRIPE_PORTAL_CONFIG_ID
// Any object found under those names that is not marked `metadata.app = conveno` is an error.
//
// This file has no relative imports, because `scripts/stripe-setup.ts` runs it with Node.
import type Stripe from "stripe";

export const PRODUCT_ID = "conveno_pro";
export const APP_METADATA = { app: "conveno" } as const;

export const PRICES = [
  {
    lookupKey: "conveno_pro_monthly",
    nickname: "Conveno Pro monthly",
    unitAmount: 600,
    interval: "month",
  },
  {
    lookupKey: "conveno_pro_yearly",
    nickname: "Conveno Pro yearly",
    unitAmount: 6000,
    interval: "year",
  },
] as const;

export const ACCOUNT_URL = "https://api.conveno.dev/account";

/** The part of the Stripe client this file uses, so tests can pass a small fake. */
export type CatalogClient = {
  products: Pick<Stripe.ProductResource, "retrieve" | "create">;
  prices: Pick<Stripe.PriceResource, "list" | "create">;
  billingPortal: {
    configurations: Pick<
      Stripe.BillingPortal.ConfigurationResource,
      "retrieve" | "create" | "update"
    >;
  };
};

export interface Catalog {
  productId: string;
  /** Price id by lookup key. */
  prices: Record<string, string>;
  /** "created" when this run made it, "found" when it was already there. */
  actions: string[];
}

const isMissing = (e: unknown): boolean => (e as { code?: string }).code === "resource_missing";

export async function ensureCatalog(stripe: CatalogClient): Promise<Catalog> {
  const actions: string[] = [];

  let product: Stripe.Product | null = null;
  try {
    product = await stripe.products.retrieve(PRODUCT_ID);
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  if (product && product.metadata?.app !== APP_METADATA.app) {
    throw new Error(
      `The Stripe product ${PRODUCT_ID} exists but is not marked metadata.app=conveno. Refusing to use it.`,
    );
  }
  if (!product) {
    product = await stripe.products.create({
      id: PRODUCT_ID,
      name: "Conveno Pro",
      description: "Conveno Pro: an end-to-end encrypted relay across your machines.",
      // Shown on card statements for subscription payments. 22 characters at most.
      statement_descriptor: "CONVENO PRO",
      metadata: { ...APP_METADATA },
    });
    actions.push(`created product ${PRODUCT_ID}`);
  } else {
    actions.push(`found product ${PRODUCT_ID}`);
  }

  const existing = await stripe.prices.list({
    lookup_keys: PRICES.map((p) => p.lookupKey),
    limit: 10,
  });
  const prices: Record<string, string> = {};
  for (const want of PRICES) {
    const found = existing.data.find((p) => p.lookup_key === want.lookupKey && p.active);
    if (found) {
      const productId = typeof found.product === "string" ? found.product : found.product.id;
      if (
        productId !== PRODUCT_ID ||
        found.unit_amount !== want.unitAmount ||
        found.currency !== "usd" ||
        found.recurring?.interval !== want.interval
      ) {
        // A price cannot be edited. Changing one means a new price and a deliberate move of the
        // lookup key, which this script will not do on its own.
        throw new Error(
          `The price with lookup key ${want.lookupKey} (${found.id}) does not match $${want.unitAmount / 100} per ${want.interval} for ${PRODUCT_ID}. Fix it in the Stripe dashboard.`,
        );
      }
      prices[want.lookupKey] = found.id;
      actions.push(`found price ${want.lookupKey}`);
      continue;
    }
    const created = await stripe.prices.create({
      product: PRODUCT_ID,
      currency: "usd",
      unit_amount: want.unitAmount,
      recurring: { interval: want.interval },
      lookup_key: want.lookupKey,
      nickname: want.nickname,
      metadata: { ...APP_METADATA },
    });
    prices[want.lookupKey] = created.id;
    actions.push(`created price ${want.lookupKey}`);
  }
  return { productId: PRODUCT_ID, prices, actions };
}

/**
 * Conveno's own Customer Portal configuration. The account's default configuration belongs to
 * whoever set it up first, so Conveno never uses it. Returns the id to save in
 * STRIPE_PORTAL_CONFIG_ID.
 */
export async function ensurePortalConfiguration(
  stripe: CatalogClient,
  catalog: Catalog,
  existingId: string | undefined,
): Promise<{ id: string; action: string }> {
  const params: Stripe.BillingPortal.ConfigurationCreateParams = {
    business_profile: { headline: "Conveno Pro" },
    default_return_url: ACCOUNT_URL,
    features: {
      customer_update: { enabled: true, allowed_updates: ["email"] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: {
        enabled: true,
        mode: "at_period_end",
        // No cancellation_reason: it is off by default, and Stripe rejects an empty options list.
      },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "create_prorations",
        products: [{ product: catalog.productId, prices: Object.values(catalog.prices) }],
      },
    },
    metadata: { ...APP_METADATA },
  };
  if (existingId) {
    const current = await stripe.billingPortal.configurations.retrieve(existingId);
    if (current.metadata?.app !== APP_METADATA.app) {
      throw new Error(
        `The portal configuration ${existingId} is not marked metadata.app=conveno. Refusing to change it.`,
      );
    }
    await stripe.billingPortal.configurations.update(existingId, params);
    return { id: existingId, action: `updated portal configuration ${existingId}` };
  }
  const created = await stripe.billingPortal.configurations.create(params);
  return { id: created.id, action: `created portal configuration ${created.id}` };
}
