import * as fs from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Ctx } from "./ctx.js";
import { isConvenoDaemonCommand, replaceStaleDaemon, runDaemon } from "./daemon.js";
import { startWait } from "./login-start.js";
import { testCtx } from "./test-utils.js";
import { VERSION } from "./version.js";

describe("replaceStaleDaemon", () => {
  const fakeConnect = (version: string | undefined, calls: string[]) => {
    let alive = true;
    return (async () => {
      if (!alive) throw new Error("ECONNREFUSED");
      return {
        daemonVersion: version,
        close: async () => undefined,
        "daemon.shutdown": async () => {
          calls.push("shutdown");
          alive = false;
          return { ok: true };
        },
      };
    }) as unknown as Ctx["connect"];
  };

  it("stops a daemon from another version, quietly", async () => {
    const calls: string[] = [];
    const ctx = await testCtx({ connect: fakeConnect("0.0.1", calls) });
    const line = await replaceStaleDaemon(ctx);
    expect(calls).toEqual(["shutdown"]);
    expect(line).toContain("0.0.1");
    expect(line).toContain(VERSION);
    expect(ctx.outText()).toBe("");
    await ctx.cleanup();
  });

  it("leaves a daemon of the same version alone", async () => {
    const calls: string[] = [];
    const ctx = await testCtx({ connect: fakeConnect(VERSION, calls) });
    expect(await replaceStaleDaemon(ctx)).toBeNull();
    expect(calls).toEqual([]);
    await ctx.cleanup();
  });

  it("does nothing when no daemon runs, and never starts one", async () => {
    const opts: boolean[] = [];
    const ctx = await testCtx({
      connect: (async (o: { autoStart?: boolean }) => {
        opts.push(o.autoStart !== false);
        throw new Error("ECONNREFUSED");
      }) as unknown as Ctx["connect"],
    });
    expect(await replaceStaleDaemon(ctx)).toBeNull();
    expect(opts).toEqual([false]);
    await ctx.cleanup();
  });
});

describe("isConvenoDaemonCommand", () => {
  it("accepts the daemon.js of an installed @conveno/cli on every OS", () => {
    for (const line of [
      "node /usr/lib/node_modules/@conveno/cli/dist/daemon.js",
      '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\dist\\daemon.js',
      "/usr/bin/node /home/u/.local/share/pnpm/global/5/.pnpm/@conveno+cli@0.1.1/node_modules/@conveno/cli/dist/daemon.js",
    ]) {
      expect(isConvenoDaemonCommand(line), line).toBe(true);
    }
  });

  it("still accepts the daemon package of releases before 0.1.1", () => {
    for (const line of [
      "node /usr/lib/node_modules/@conveno/cli/node_modules/@conveno/daemon/dist/bin.js",
      '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@conveno\\cli\\node_modules\\@conveno\\daemon\\dist\\bin.js',
      "/usr/bin/node /home/u/.local/share/pnpm/global/5/.pnpm/@conveno+cli@0.1.0/node_modules/@conveno/daemon/dist/bin.js",
    ]) {
      expect(isConvenoDaemonCommand(line), line).toBe(true);
    }
  });

  it("accepts the entry script this install resolved, however it is spelled", () => {
    const entry = "/work/conveno/packages/daemon/dist/bin.js";
    expect(isConvenoDaemonCommand(`node ${entry}`, entry)).toBe(true);
    const win = "C:\\work\\conveno\\packages\\daemon\\dist\\bin.js";
    expect(
      isConvenoDaemonCommand(`node.exe ${win}`, "C:/work/conveno/packages/daemon/dist/bin.js"),
    ).toBe(true);
    expect(isConvenoDaemonCommand(`node.exe ${win.toUpperCase()}`, win)).toBe(true);
  });

  it("rejects anything else, including look-alikes", () => {
    for (const line of [
      "node -e setInterval(() => {}, 1000)",
      "node /work/app/server.js",
      "node C:\\tools\\other\\bin.js",
      "/usr/bin/vim notes-about-@conveno/daemon.txt",
      "node /x/@conveno/daemon/dist/other.js",
      "node /x/@conveno/daemon-extras/dist/bin.js",
      "node /x/@conveno/cli/dist/bin.js",
      "node /x/@conveno/cli-extras/dist/daemon.js",
    ]) {
      expect(isConvenoDaemonCommand(line, "/work/conveno/packages/daemon/dist/bin.js"), line).toBe(
        false,
      );
    }
    expect(isConvenoDaemonCommand("node /work/app/server.js")).toBe(false);
  });
});

describe("runDaemon restart", () => {
  /** A fake daemon: answers until `daemon.shutdown`, comes back when connect auto-starts it. */
  const fake = (calls: string[], opts: { shutdownFails?: boolean } = {}) => {
    let alive = true;
    return (async (o: { autoStart?: boolean }) => {
      if (!alive) {
        if (o.autoStart === false) throw new Error("ECONNREFUSED");
        calls.push("start");
        alive = true;
      }
      return {
        close: async () => undefined,
        "daemon.shutdown": async () => {
          if (opts.shutdownFails) throw new Error("no");
          calls.push("shutdown");
          alive = false;
          return { ok: true };
        },
      };
    }) as unknown as Ctx["connect"];
  };

  it("stops the running daemon, then starts it, and says so plainly", async () => {
    const calls: string[] = [];
    const ctx = await testCtx({ connect: fake(calls) });
    expect(await runDaemon(ctx, ["restart"])).toBe(0);
    expect(calls).toEqual(["shutdown", "start"]);
    expect(ctx.outText()).toContain("Conveno restarted.");
    expect(ctx.outText()).not.toContain("Stopped");
    await ctx.cleanup();
  });

  it("starts the daemon when none was running", async () => {
    const calls: string[] = [];
    const base = fake(calls);
    let up = false;
    const ctx = await testCtx({
      connect: (async (o: { autoStart?: boolean }) => {
        if (!up && o.autoStart === false) throw new Error("ECONNREFUSED");
        if (!up) {
          up = true;
          calls.push("start");
        }
        return (base as (o: unknown) => unknown)(o);
      }) as unknown as Ctx["connect"],
    });
    expect(await runDaemon(ctx, ["restart"])).toBe(0);
    expect(calls).toEqual(["start"]);
    expect(ctx.outText()).toContain("Conveno restarted.");
    await ctx.cleanup();
  });

  it("leaves the daemon alone and fails when it will not stop", async () => {
    const calls: string[] = [];
    const ctx = await testCtx({ connect: fake(calls, { shutdownFails: true }) });
    expect(await runDaemon(ctx, ["restart"])).toBe(1);
    expect(calls).toEqual([]);
    expect(ctx.outText()).not.toContain("restarted");
    await ctx.cleanup();
  });

  it("is listed in the unknown-command hint", async () => {
    const ctx = await testCtx({});
    expect(await runDaemon(ctx, ["restar"])).toBe(2);
    expect(ctx.errText()).toContain("restart");
    await ctx.cleanup();
  });
});

describe("runDaemon start through the service manager", () => {
  /** A Linux ctx with a unit already in place, so `start` goes through systemctl. */
  const managed = async (systemctl: (args: string[]) => number) => {
    const calls: string[] = [];
    const flags: boolean[] = [];
    let up = false;
    const ctx = await testCtx({
      platform: "linux",
      env: { PATH: "/usr/bin" },
      daemonEntry: "/pkg/dist/daemon.js",
      spawnRunner: ["/usr/bin/node", "/pkg/dist/bin.js"],
      exec: async (cmd, args) => {
        calls.push(`${cmd} ${args.join(" ")}`);
        const code = cmd === "systemctl" ? systemctl(args) : 0;
        if (cmd === "systemctl" && args.includes("start") && code === 0) up = true;
        return { code, stdout: "" };
      },
      connect: (async (o: { autoStart?: boolean }) => {
        flags.push(o.autoStart === true);
        if (!up) {
          if (o.autoStart !== true) throw new Error("ECONNREFUSED");
          calls.push("spawn");
          up = true;
        }
        return { close: async () => undefined };
      }) as unknown as Ctx["connect"],
    });
    const dir = join(ctx.home, ".config/systemd/user");
    await mkdir(dir, { recursive: true });
    const { unitText } = await import("./login-start.js");
    await writeFile(
      join(dir, "conveno.service"),
      unitText("/usr/bin/node", "/pkg/dist/daemon.js", "/usr/bin"),
    );
    return { ctx, calls, flags };
  };

  it("start asks systemd and does not spawn a second copy", async () => {
    startWait.ms = 300;
    const { ctx, calls, flags } = await managed(() => 0);
    expect(await runDaemon(ctx, ["start"])).toBe(0);
    expect(calls).toContain("systemctl --user start conveno.service");
    expect(calls).not.toContain("spawn");
    expect(flags.every((f) => !f)).toBe(true);
    await ctx.cleanup();
  });

  it("falls back to the CLI's own start when systemctl fails", async () => {
    startWait.ms = 300;
    const { ctx, calls } = await managed((args) => (args.includes("start") ? 1 : 0));
    expect(await runDaemon(ctx, ["start"])).toBe(0);
    expect(calls).toContain("spawn");
    expect(ctx.errText()).not.toContain("error");
    await ctx.cleanup();
  });

  it("restart is stop, then a systemd start", async () => {
    startWait.ms = 300;
    const { ctx, calls } = await managed(() => 0);
    // Something answers, so restart sends the shutdown first.
    let alive = true;
    const inner = ctx.connect;
    ctx.connect = (async (o: { autoStart?: boolean }) => {
      if (alive && !calls.includes("systemctl --user start conveno.service")) {
        return {
          close: async () => undefined,
          "daemon.shutdown": async () => {
            calls.push("shutdown");
            alive = false;
            return { ok: true };
          },
        };
      }
      return (inner as (o: unknown) => unknown)(o);
    }) as unknown as Ctx["connect"];
    expect(await runDaemon(ctx, ["restart"])).toBe(0);
    expect(calls.indexOf("shutdown")).toBeLessThan(
      calls.indexOf("systemctl --user start conveno.service"),
    );
    expect(calls).not.toContain("spawn");
    expect(ctx.outText()).toContain("Conveno restarted.");
    await ctx.cleanup();
  });
});

describe("the stopped hold", () => {
  const { existsSync } = fs;
  const fakeDaemon = (calls: string[], hold: () => boolean) => {
    let alive = true;
    return (async (o: { autoStart?: boolean }) => {
      if (!alive) {
        if (o.autoStart === false) throw new Error("ECONNREFUSED");
        calls.push(`start(hold ${hold() ? "on" : "off"})`);
        alive = true;
      }
      return {
        close: async () => undefined,
        "daemon.shutdown": async () => {
          calls.push(`shutdown(hold ${hold() ? "on" : "off"})`);
          alive = false;
          return { ok: true };
        },
      };
    }) as unknown as Ctx["connect"];
  };
  const holdPath = (ctx: Ctx) => join(ctx.dataDir, "stopped");

  it("daemon stop writes the hold before it shuts the daemon down", async () => {
    const calls: string[] = [];
    let ctxRef: Ctx | undefined;
    const ctx = await testCtx({
      connect: fakeDaemon(calls, () => (ctxRef ? existsSync(holdPath(ctxRef)) : false)),
    });
    ctxRef = ctx;
    expect(await runDaemon(ctx, ["stop"])).toBe(0);
    expect(calls).toEqual(["shutdown(hold on)"]);
    expect(existsSync(holdPath(ctx))).toBe(true);
    await ctx.cleanup();
  });

  it("daemon stop on a daemon that is not running still holds", async () => {
    const ctx = await testCtx({
      connect: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as Ctx["connect"],
    });
    expect(await runDaemon(ctx, ["stop"])).toBe(0);
    expect(existsSync(holdPath(ctx))).toBe(true);
    await ctx.cleanup();
  });

  it("a stop that fails takes the hold back", async () => {
    const ctx = await testCtx({
      connect: (async () => ({
        close: async () => undefined,
        "daemon.shutdown": async () => {
          throw new Error("no");
        },
      })) as unknown as Ctx["connect"],
    });
    expect(await runDaemon(ctx, ["stop"])).toBe(1);
    expect(existsSync(holdPath(ctx))).toBe(false);
    await ctx.cleanup();
  });

  it("start removes the hold before it connects with auto-start", async () => {
    const calls: string[] = [];
    let ctxRef: Ctx | undefined;
    const base = fakeDaemon(calls, () => (ctxRef ? existsSync(holdPath(ctxRef)) : false));
    let up = false;
    const ctx = await testCtx({
      connect: (async (o: { autoStart?: boolean }) => {
        if (!up && o.autoStart === false) throw new Error("ECONNREFUSED");
        if (!up) {
          up = true;
          calls.push(`start(hold ${ctxRef && existsSync(holdPath(ctxRef)) ? "on" : "off"})`);
        }
        return (base as (o: unknown) => unknown)(o);
      }) as unknown as Ctx["connect"],
    });
    ctxRef = ctx;
    await writeFile(holdPath(ctx), "");
    expect(await runDaemon(ctx, ["start"])).toBe(0);
    expect(calls).toEqual(["start(hold off)"]);
    expect(existsSync(holdPath(ctx))).toBe(false);
    await ctx.cleanup();
  });

  it("restart stops without a hold, starts, and leaves none", async () => {
    const calls: string[] = [];
    let ctxRef: Ctx | undefined;
    const ctx = await testCtx({
      connect: fakeDaemon(calls, () => (ctxRef ? existsSync(holdPath(ctxRef)) : false)),
    });
    ctxRef = ctx;
    await writeFile(holdPath(ctx), "");
    expect(await runDaemon(ctx, ["restart"])).toBe(0);
    expect(calls).toEqual(["shutdown(hold off)", "start(hold off)"]);
    expect(existsSync(holdPath(ctx))).toBe(false);
    await ctx.cleanup();
  });

  it("status says stopped, and how to start it, while held", async () => {
    const ctx = await testCtx({
      connect: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as Ctx["connect"],
    });
    await writeFile(holdPath(ctx), "");
    expect(await runDaemon(ctx, ["status"])).toBe(1);
    expect(ctx.outText()).toContain("daemon stopped");
    expect(ctx.outText()).toContain("conveno daemon start");
    await ctx.cleanup();
  });
});
