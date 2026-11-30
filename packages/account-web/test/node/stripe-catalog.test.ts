import { describe, expect, it, vi } from "vitest";
import {
  type CatalogClient,
  ensureCatalog,
  ensurePortalConfiguration,
  PRODUCT_ID,
} from "../../src/stripe-catalog.ts";

const missing = () => Object.assign(new Error("No such product"), { code: "resource_missing" });

function client(over: { product?: unknown; prices?: unknown[]; portal?: unknown } = {}) {
  const products = {
    retrieve: vi.fn(async () => {
      if (over.product === undefined) throw missing();
      return over.product;
    }),
    create: vi.fn(async (p: { id: string }) => ({ id: p.id, metadata: { app: "conveno" } })),
  };
  const prices = {
    list: vi.fn(async () => ({ data: over.prices ?? [] })),
    create: vi.fn(async (p: { lookup_key: string }) => ({ id: `price_${p.lookup_key}` })),
  };
  const configurations = {
    retrieve: vi.fn(async () => over.portal ?? { metadata: { app: "conveno" } }),
    create: vi.fn(async () => ({ id: "bpc_new" })),
    update: vi.fn(async () => ({})),
  };
  const stripe = { products, prices, billingPortal: { configurations } };
  return { stripe: stripe as unknown as CatalogClient, products, prices, configurations };
}

const price = (lookupKey: string, over: Record<string, unknown> = {}) => ({
  id: `price_${lookupKey}`,
  lookup_key: lookupKey,
  active: true,
  product: PRODUCT_ID,
  currency: "usd",
  unit_amount: lookupKey.endsWith("monthly") ? 600 : 6000,
  recurring: { interval: lookupKey.endsWith("monthly") ? "month" : "year" },
  ...over,
});

describe("ensureCatalog", () => {
  it("creates the product and both prices with clear names and metadata", async () => {
    const c = client();
    const catalog = await ensureCatalog(c.stripe);
    expect(c.products.create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "conveno_pro",
        name: "Conveno Pro",
        statement_descriptor: "CONVENO PRO",
        metadata: { app: "conveno" },
      }),
    );
    const created = c.prices.create.mock.calls.map(([p]) => p);
    expect(created).toEqual([
      expect.objectContaining({
        unit_amount: 600,
        currency: "usd",
        recurring: { interval: "month" },
        lookup_key: "conveno_pro_monthly",
        metadata: { app: "conveno" },
      }),
      expect.objectContaining({
        unit_amount: 6000,
        currency: "usd",
        recurring: { interval: "year" },
        lookup_key: "conveno_pro_yearly",
      }),
    ]);
    expect(catalog.prices).toEqual({
      conveno_pro_monthly: "price_conveno_pro_monthly",
      conveno_pro_yearly: "price_conveno_pro_yearly",
    });
  });

  it("creates nothing the second time", async () => {
    const c = client({
      product: { id: PRODUCT_ID, metadata: { app: "conveno" } },
      prices: [price("conveno_pro_monthly"), price("conveno_pro_yearly")],
    });
    const catalog = await ensureCatalog(c.stripe);
    expect(c.products.create).not.toHaveBeenCalled();
    expect(c.prices.create).not.toHaveBeenCalled();
    expect(catalog.actions.every((a) => a.startsWith("found"))).toBe(true);
  });

  it("creates only the price that is missing", async () => {
    const c = client({
      product: { id: PRODUCT_ID, metadata: { app: "conveno" } },
      prices: [price("conveno_pro_monthly")],
    });
    await ensureCatalog(c.stripe);
    expect(c.prices.create).toHaveBeenCalledTimes(1);
    expect(c.prices.create.mock.calls[0]?.[0]).toMatchObject({ lookup_key: "conveno_pro_yearly" });
  });

  it("never lists products, only reads its own by id and prices by its own lookup keys", async () => {
    const c = client();
    await ensureCatalog(c.stripe);
    expect(c.products.retrieve).toHaveBeenCalledWith("conveno_pro");
    expect(c.prices.list).toHaveBeenCalledWith(
      expect.objectContaining({ lookup_keys: ["conveno_pro_monthly", "conveno_pro_yearly"] }),
    );
    expect(Object.keys(c.products).sort()).toEqual(["create", "retrieve"]);
  });

  it("refuses a product with our id that is not ours", async () => {
    const c = client({ product: { id: PRODUCT_ID, metadata: {} } });
    await expect(ensureCatalog(c.stripe)).rejects.toThrow(/Refusing/);
  });

  it("refuses a price that has the wrong amount", async () => {
    const c = client({
      product: { id: PRODUCT_ID, metadata: { app: "conveno" } },
      prices: [price("conveno_pro_monthly", { unit_amount: 700 })],
    });
    await expect(ensureCatalog(c.stripe)).rejects.toThrow(/does not match/);
  });

  it("refuses a lookup key that sits on another product", async () => {
    const c = client({
      product: { id: PRODUCT_ID, metadata: { app: "conveno" } },
      prices: [price("conveno_pro_monthly", { product: "prod_other_brand" })],
    });
    await expect(ensureCatalog(c.stripe)).rejects.toThrow(/does not match/);
  });

  it("passes on an unexpected Stripe error", async () => {
    const c = client();
    c.products.retrieve.mockRejectedValueOnce(new Error("rate limited"));
    await expect(ensureCatalog(c.stripe)).rejects.toThrow("rate limited");
  });
});

describe("ensurePortalConfiguration", () => {
  const catalog = {
    productId: PRODUCT_ID,
    prices: { conveno_pro_monthly: "price_m", conveno_pro_yearly: "price_y" },
    actions: [],
  };

  it("creates a configuration limited to Conveno's product and prices", async () => {
    const c = client();
    const r = await ensurePortalConfiguration(c.stripe, catalog, undefined);
    expect(r.id).toBe("bpc_new");
    const params = (
      c.configurations.create.mock.calls as unknown as [Record<string, unknown>][]
    )[0]?.[0];
    expect(params).toMatchObject({
      metadata: { app: "conveno" },
      features: {
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        subscription_update: {
          products: [{ product: "conveno_pro", prices: ["price_m", "price_y"] }],
        },
      },
    });
  });

  it("updates the configuration it made before", async () => {
    const c = client();
    const r = await ensurePortalConfiguration(c.stripe, catalog, "bpc_old");
    expect(r.id).toBe("bpc_old");
    expect(c.configurations.update).toHaveBeenCalledWith("bpc_old", expect.anything());
    expect(c.configurations.create).not.toHaveBeenCalled();
  });

  it("refuses to change a configuration that is not Conveno's", async () => {
    const c = client({ portal: { metadata: {} } });
    await expect(ensurePortalConfiguration(c.stripe, catalog, "bpc_other")).rejects.toThrow(
      /Refusing/,
    );
    expect(c.configurations.update).not.toHaveBeenCalled();
  });
});
