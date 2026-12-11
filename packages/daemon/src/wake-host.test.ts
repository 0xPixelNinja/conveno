import type { HostedWakeRequest } from "@conveno/core";
import { afterEach, describe, expect, it } from "vitest";
import { type Harness, startHarness } from "./test-utils.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

const CONV = "ec33ebf9-0cba-4100-8142-c61503f6c587";
const params = (over: Record<string, unknown> = {}) => ({
  cli: "antigravity",
  nativeId: CONV,
  exe: "/usr/local/bin/agy",
  env: { ANTIGRAVITY_CSRF_TOKEN: "secret-token", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567" },
  hostPid: 4242,
  ...over,
});

/** A host whose wakes run until stopped, or until the test ends one. */
function fakeHost() {
  const started: HostedWakeRequest[] = [];
  const ends: (() => void)[] = [];
  let stopped = 0;
  return {
    started,
    ends,
    stopped: () => stopped,
    host: {
      exeNames: ["agy", "agy.exe"],
      start: (req: HostedWakeRequest) => {
        started.push(req);
        let end: () => void = () => undefined;
        const done = new Promise<void>((r) => {
          end = r;
        });
        ends.push(end);
        return {
          stop: () => {
            stopped++;
            end();
          },
          done,
        };
      },
    },
  };
}

describe("wake.host", () => {
  it("says it cannot host a CLI it has no host for", async () => {
    h = await startHarness();
    const c = await h.authed();
    expect(await c.call("wake.host", params())).toEqual({ hosted: false });
  });

  it("runs one wake per window, replaces it on a newer request, and stops all at daemon stop", async () => {
    const f = fakeHost();
    h = await startHarness({ wakeHosts: { antigravity: f.host } });
    const c = await h.authed();
    expect(await c.call("wake.host", params())).toEqual({ hosted: true });
    expect(f.started[0]).toEqual({
      nativeId: CONV,
      exe: "/usr/local/bin/agy",
      env: { ANTIGRAVITY_CSRF_TOKEN: "secret-token", ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4567" },
      hostPid: 4242,
    });
    // The same window again: the older wake stops.
    expect(await c.call("wake.host", params())).toEqual({ hosted: true, already: true });
    expect(f.stopped()).toBe(1);
    // Another window: both run.
    await c.call("wake.host", params({ hostPid: 4343 }));
    expect(f.stopped()).toBe(1);
    // A wake that ended by itself is forgotten; the other still stops with the daemon.
    f.ends[2]?.();
    await new Promise((r) => setTimeout(r, 10));
    await h.daemon.close();
    expect(f.stopped()).toBe(2);
  });

  it("runs no program but agy's own", async () => {
    const f = fakeHost();
    h = await startHarness({ wakeHosts: { antigravity: f.host } });
    const c = await h.authed();
    for (const exe of ["/bin/sh", "C:\\Windows\\System32\\cmd.exe", "/tmp/agy-evil", "agy.cmd"]) {
      expect(await c.call("wake.host", params({ exe })), exe).toEqual({ hosted: false });
    }
    expect(f.started).toEqual([]);
    expect(await c.call("wake.host", params({ exe: "C:\\Users\\a\\AGY.EXE" }))).toEqual({
      hosted: true,
    });
  });

  it("takes only agy's own variables, and logs nothing of them", async () => {
    const f = fakeHost();
    h = await startHarness({ wakeHosts: { antigravity: f.host } });
    const c = await h.authed();
    const bad = await c.rpc("wake.host", params({ env: { PATH: "/bin" } }));
    expect(bad.error?.message).toBe("Invalid params");
    expect(JSON.stringify(bad)).not.toContain("/bin");
    await c.call("wake.host", params());
    await h.daemon.close();
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    let log = "";
    try {
      log = readFileSync(join(h.dir, "logs", "daemon.log"), "utf8");
    } catch {
      // No log at all is fine too.
    }
    expect(log).not.toContain("secret-token");
    expect(log).not.toContain("4567");
  });

  it("names a new instance in the handshake after a restart", async () => {
    h = await startHarness();
    const { newAuthNonce } = await import("@conveno/core");
    const { PROTOCOL_VERSION } = await import("@conveno/protocol");
    const hello = async () =>
      (await (
        await h?.client()
      )?.call("hello", {
        protocolVersion: PROTOCOL_VERSION,
        client: "cli",
        nonce: newAuthNonce(),
      })) as { instance: string };
    const first = (await hello()).instance;
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect((await hello()).instance).toBe(first);
    await h.restart();
    expect((await hello()).instance).not.toBe(first);
  });
});
