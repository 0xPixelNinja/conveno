import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, register, startHarness } from "./test-utils.js";

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(async () => {
  await h.stop();
});

interface Row {
  id: string;
  name: string;
  cwd: string;
  variant?: string;
  repo?: { root: string };
}

const install = "/opt/Antigravity";

describe("session.setCwd", () => {
  it("moves an app session to its workspace and renames it after the folder", async () => {
    const c = await h.authed();
    const ws = join(h.dir, "arp-shield");
    mkdirSync(join(ws, ".git"), { recursive: true });
    const s = (await register(c, { cli: "antigravity", cwd: install, hostPid: 9, variant: "app" }))
      .session as Row;
    expect(s.variant).toBe("app");
    expect(s.name).toBe("antigravity@antigravity-1");
    const moved = (await c.call("session.setCwd", { sessionId: s.id, cwd: ws })).session as Row;
    expect(moved.cwd).toBe(ws);
    expect(moved.repo?.root).toBe(ws);
    expect(moved.name).toBe("antigravity@arp-shield-1");
    expect(moved.variant).toBe("app");
  });

  it("keeps a name the user chose", async () => {
    const c = await h.authed();
    const s = (await register(c, { cli: "antigravity", cwd: install, hostPid: 9, variant: "app" }))
      .session as Row;
    await c.call("session.rename", { sessionId: s.id, name: "mine" });
    const moved = (await c.call("session.setCwd", { sessionId: s.id, cwd: join(h.dir, "w") }))
      .session as Row;
    expect(moved.cwd).toBe(join(h.dir, "w"));
    expect(moved.name).toBe("mine");
  });

  it("does not move a CLI session", async () => {
    const c = await h.authed();
    const s = (await register(c, { cli: "antigravity", cwd: "/work/api", hostPid: 9 }))
      .session as Row;
    const same = (await c.call("session.setCwd", { sessionId: s.id, cwd: "/work/other" }))
      .session as Row;
    expect(same.cwd).toBe("/work/api");
    expect(same.name).toBe(s.name);
    expect(same.variant).toBeUndefined();
  });

  it("lets a hook mark a session as the app, then moves it", async () => {
    const c = await h.authed();
    const s = (await register(c, { cli: "antigravity", cwd: install, hostPid: 9 })).session as Row;
    const moved = (
      await c.call("session.setCwd", { sessionId: s.id, cwd: "/work/shop", variant: "app" })
    ).session as Row;
    expect(moved.variant).toBe("app");
    expect(moved.cwd).toBe("/work/shop");
    expect(moved.name).toBe("antigravity@shop-1");
  });

  it("refuses a relative path and control characters", async () => {
    const c = await h.authed();
    const s = (await register(c, { cli: "antigravity", cwd: install, hostPid: 9, variant: "app" }))
      .session as Row;
    await expect(c.call("session.setCwd", { sessionId: s.id, cwd: "rel/dir" })).rejects.toThrow();
    await expect(c.call("session.setCwd", { sessionId: s.id, cwd: "/a\u0007b" })).rejects.toThrow();
  });
});
