import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_COMPAT } from "./compat.js";
import { COMPAT_CACHE_MS, fetchCompat, readCompatCache } from "./compat-source.js";

const remote = {
  schema: 2,
  tools: { codex: { minimum: "0.150.0", broken: [{ from: "0.160.0", why: "It hangs." }] } },
  acpAdapters: { "@x/y": "1.0.0" },
};
const reply = (body: unknown, ok = true): typeof fetch =>
  (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

let dir: string;
let cacheFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "compat-"));
  cacheFile = join(dir, "sub", "compat-cache.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("fetchCompat", () => {
  it("fetches, validates and caches a good copy", async () => {
    const c = await fetchCompat({ cacheFile, now: 1000, disabled: false, fetch: reply(remote) });
    expect(c.tools.codex?.minimum).toBe("0.150.0");
    expect(JSON.parse(readFileSync(cacheFile, "utf8")).checkedAt).toBe(1000);
  });

  it("uses a cached copy under 24 hours old without a request", async () => {
    await fetchCompat({ cacheFile, now: 1000, disabled: false, fetch: reply(remote) });
    const never = (async () => {
      throw new Error("no request expected");
    }) as unknown as typeof fetch;
    const c = await fetchCompat({
      cacheFile,
      now: 1000 + COMPAT_CACHE_MS - 1,
      disabled: false,
      fetch: never,
    });
    expect(c.tools.codex?.minimum).toBe("0.150.0");
  });

  it("asks again once the cache is 24 hours old", async () => {
    await fetchCompat({ cacheFile, now: 1000, disabled: false, fetch: reply(remote) });
    const newer = { ...remote, tools: { codex: { minimum: "0.151.0" } } };
    const c = await fetchCompat({
      cacheFile,
      now: 1000 + COMPAT_CACHE_MS,
      disabled: false,
      fetch: reply(newer),
    });
    expect(c.tools.codex?.minimum).toBe("0.151.0");
  });

  it("falls back to the bundled copy on a malformed answer, and caches nothing", async () => {
    for (const body of [{ schema: 1 }, "x", null, { ...remote, tools: [] }]) {
      const c = await fetchCompat({ cacheFile, now: 1, disabled: false, fetch: reply(body) });
      expect(c).toBe(BUNDLED_COMPAT);
    }
    expect(readCompatCache(cacheFile, 1)).toBe(BUNDLED_COMPAT);
  });

  it("falls back on a bad status or a failed request", async () => {
    expect(
      await fetchCompat({ cacheFile, now: 1, disabled: false, fetch: reply(remote, false) }),
    ).toBe(BUNDLED_COMPAT);
    const boom = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchCompat({ cacheFile, now: 1, disabled: false, fetch: boom })).toBe(
      BUNDLED_COMPAT,
    );
  });

  it("gives up after the timeout", async () => {
    const slow = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const t0 = Date.now();
    const c = await fetchCompat({ cacheFile, now: 1, disabled: false, fetch: slow, timeoutMs: 30 });
    expect(c).toBe(BUNDLED_COMPAT);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("does not request when disabled, and still uses a fresh cache", async () => {
    let calls = 0;
    const spy = (async () => {
      calls++;
      return { ok: true, json: async () => remote };
    }) as unknown as typeof fetch;
    expect(await fetchCompat({ cacheFile, now: 1, disabled: true, fetch: spy })).toBe(
      BUNDLED_COMPAT,
    );
    await fetchCompat({ cacheFile, now: 1, disabled: false, fetch: reply(remote) });
    const c = await fetchCompat({ cacheFile, now: 2, disabled: true, fetch: spy });
    expect(c.tools.codex?.minimum).toBe("0.150.0");
    expect(calls).toBe(0);
  });
});

describe("readCompatCache", () => {
  it("never fetches: fresh cache, else bundled", async () => {
    await fetchCompat({ cacheFile, now: 1000, disabled: false, fetch: reply(remote) });
    expect(readCompatCache(cacheFile, 2000).tools.codex?.minimum).toBe("0.150.0");
    expect(readCompatCache(cacheFile, 1000 + COMPAT_CACHE_MS)).toBe(BUNDLED_COMPAT);
    expect(readCompatCache(undefined, 1)).toBe(BUNDLED_COMPAT);
  });

  it("ignores a cache file that is not valid", () => {
    writeFileSync(join(dir, "bad.json"), "{nope");
    expect(readCompatCache(join(dir, "bad.json"), 1)).toBe(BUNDLED_COMPAT);
    writeFileSync(join(dir, "old.json"), JSON.stringify({ checkedAt: 1, compat: { schema: 1 } }));
    expect(readCompatCache(join(dir, "old.json"), 2)).toBe(BUNDLED_COMPAT);
  });
});
