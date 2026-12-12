import { describe, expect, it } from "vitest";
import { createNotifier, type NotifyRun } from "./notify.js";

function setup(platform: NodeJS.Platform, windowMs?: number) {
  const runs: NotifyRun[] = [];
  let t = 1_000;
  const notify = createNotifier({
    platform,
    spawner: (r) => void runs.push(r),
    now: () => t,
    ...(windowMs === undefined ? {} : { windowMs }),
  });
  return {
    runs,
    notify,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const nasty = `it's "x"\n$(touch /tmp/p) \`id\` ; & \\`;

describe("notify per platform", () => {
  it("linux runs notify-send with title and body as args", () => {
    const { runs, notify } = setup("linux");
    notify({ title: "T", body: "B", key: "k" });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.file).toBe("notify-send");
    expect(runs[0]?.args.slice(-2)).toEqual(["T", "B"]);
    expect(runs[0]?.timeoutMs).toBe(5_000);
  });

  it("mac passes text through argv, not the script", () => {
    const { runs, notify } = setup("darwin");
    notify({ title: nasty, body: nasty, key: "k" });
    const run = runs[0];
    expect(run?.file).toBe("osascript");
    expect(run?.args.slice(-2)).toEqual([nasty, nasty]);
    const scripts = run?.args.filter((_, i) => run.args[i - 1] === "-e") ?? [];
    expect(scripts.join("\n")).not.toContain("touch");
    expect(scripts[0]).toBe("on run argv");
  });

  it("windows passes text in env and an encoded command", () => {
    const { runs, notify } = setup("win32");
    notify({ title: nasty, body: "B", key: "k" });
    const run = runs[0];
    expect(run?.file).toBe("powershell.exe");
    expect(run?.env).toEqual({ CONVENO_NOTIFY_TITLE: nasty, CONVENO_NOTIFY_BODY: "B" });
    const i = run?.args.indexOf("-EncodedCommand") ?? -1;
    expect(i).toBeGreaterThan(-1);
    const script = Buffer.from(run?.args[i + 1] ?? "", "base64").toString("utf16le");
    expect(script).toContain("ToastNotificationManager");
    expect(script).toContain("1AC14E77-02E7-4E5D-B744-2EB1AE5198B7");
    expect(script).not.toContain("touch");
    expect(run?.args.join(" ")).not.toContain("touch");
  });

  it("does nothing on other platforms", () => {
    const { runs, notify } = setup("freebsd");
    notify({ title: "T", body: "B", key: "k" });
    expect(runs).toEqual([]);
  });

  it("linux text with quotes and $() stays one arg each", () => {
    const { runs, notify } = setup("linux");
    notify({ title: nasty, body: nasty, key: "k" });
    expect(runs[0]?.args.slice(-2)).toEqual([nasty, nasty]);
  });
});

describe("rate limit", () => {
  it("fires once per key inside the window, again after it", () => {
    const { runs, notify, advance } = setup("linux", 100);
    notify({ title: "a", body: "b", key: "k" });
    advance(99);
    notify({ title: "a", body: "b", key: "k" });
    expect(runs).toHaveLength(1);
    advance(1);
    notify({ title: "a", body: "b", key: "k" });
    expect(runs).toHaveLength(2);
  });

  it("limits each key on its own", () => {
    const { runs, notify } = setup("linux");
    notify({ title: "a", body: "b", key: "one" });
    notify({ title: "a", body: "b", key: "two" });
    expect(runs).toHaveLength(2);
  });

  it("defaults to ten minutes", () => {
    const { runs, notify, advance } = setup("linux");
    notify({ title: "a", body: "b", key: "k" });
    advance(10 * 60_000 - 1);
    notify({ title: "a", body: "b", key: "k" });
    expect(runs).toHaveLength(1);
    advance(1);
    notify({ title: "a", body: "b", key: "k" });
    expect(runs).toHaveLength(2);
  });
});

describe("failures", () => {
  it("never throws when the spawner throws", () => {
    const notify = createNotifier({
      platform: "linux",
      spawner: () => {
        throw new Error("ENOENT");
      },
    });
    expect(() => notify({ title: "a", body: "b", key: "k" })).not.toThrow();
  });
});
