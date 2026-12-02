import { existsSync } from "node:fs";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PENDING_TURN_MAX_AGE_MS, pendingTurn } from "./pending-turn.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-pending-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("pendingTurn", () => {
  it("is taken once", async () => {
    const p = pendingTurn(dir, "t");
    expect(await p.take("a")).toBe(false);
    await p.mark("a");
    expect(await p.take("a")).toBe(true);
    expect(await p.take("a")).toBe(false);
  });

  it("ignores and removes a stale note", async () => {
    const p = pendingTurn(dir, "t");
    await p.mark("a");
    const old = (Date.now() - PENDING_TURN_MAX_AGE_MS - 60_000) / 1000;
    await utimes(join(dir, "t", "a"), old, old);
    expect(await p.take("a")).toBe(false);
    await p.mark("b");
    await p.clear("b");
    expect(await p.take("b")).toBe(false);
  });

  it("removes stale notes when it marks a new one", async () => {
    const p = pendingTurn(dir, "t");
    await p.mark("old");
    const old = (Date.now() - PENDING_TURN_MAX_AGE_MS - 60_000) / 1000;
    await utimes(join(dir, "t", "old"), old, old);
    await p.mark("new");
    expect(existsSync(join(dir, "t", "old"))).toBe(false);
    expect(existsSync(join(dir, "t", "new"))).toBe(true);
  });

  it("keeps an id to one plain file name", async () => {
    const p = pendingTurn(dir, "t");
    await p.mark("../x/y");
    expect(await p.take("../x/y")).toBe(true);
  });
});
