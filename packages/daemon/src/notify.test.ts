import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appleScriptString,
  bodyFor,
  type Command,
  commandFor,
  createNotifier,
  NOTIFY_WINDOW_MS,
  toastScript,
  xmlEscape,
} from "./notify.js";

let dir: string;
let settings: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "conveno-notify-"));
  settings = join(dir, "settings.json");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const linuxEnv = { DISPLAY: ":0", PATH: "" };
function make(extra: Partial<Parameters<typeof createNotifier>[0]> = {}) {
  const shown: Command[] = [];
  const n = createNotifier({
    settingsPath: settings,
    env: linuxEnv,
    platform: "linux",
    run: (c) => shown.push(c),
    onPath: () => true,
    ...extra,
  });
  return { n, shown };
}
const q = (from = "codex-fix", text = "Ship the migration now?") => ({
  from,
  text,
  kind: "question" as const,
});

describe("body", () => {
  it("names the sender and clips the first line", () => {
    expect(bodyFor(q())).toBe("codex-fix asks: Ship the migration now?");
    const long = bodyFor(q("a", "x".repeat(200)));
    expect(long.length).toBeLessThan(100);
    expect(long.endsWith("...")).toBe(true);
  });
  it("flattens newlines and redacts secrets", () => {
    const b = bodyFor(q("a", "use sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 now\nplease"));
    expect(b).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(b).not.toContain("\n");
  });
  it("words a permission request", () => {
    expect(bodyFor({ from: "w", text: "run npm test", kind: "permission" })).toBe(
      "w wants to: run npm test",
    );
  });
});

describe("batching", () => {
  it("shows the first at once and batches the rest within the window", () => {
    const { n, shown } = make();
    n.notify(q("a", "one"));
    expect(shown).toHaveLength(1);
    n.notify(q("b", "two"));
    n.notify(q("c", "three"));
    expect(shown).toHaveLength(1);
    vi.advanceTimersByTime(NOTIFY_WINDOW_MS);
    expect(shown).toHaveLength(2);
    expect(shown[1]?.args.join(" ")).toContain("2 things need you");
    // Nothing more is pending.
    vi.advanceTimersByTime(NOTIFY_WINDOW_MS * 3);
    expect(shown).toHaveLength(2);
  });
  it("shows a single late item as itself", () => {
    const { n, shown } = make();
    n.notify(q("a", "one"));
    vi.advanceTimersByTime(3_000);
    n.notify(q("b", "two"));
    vi.advanceTimersByTime(NOTIFY_WINDOW_MS);
    expect(shown).toHaveLength(2);
    expect(shown[1]?.args.join(" ")).toContain("b asks: two");
  });
  it("shows again once the window has passed", () => {
    const { n, shown } = make();
    n.notify(q());
    vi.advanceTimersByTime(NOTIFY_WINDOW_MS + 1);
    n.notify(q());
    expect(shown).toHaveLength(2);
  });
});

describe("switches", () => {
  it("is off when saved as off, and live", () => {
    const { n, shown } = make();
    writeFileSync(settings, JSON.stringify({ notifyDesktop: false }));
    n.notify(q());
    expect(shown).toHaveLength(0);
    writeFileSync(settings, JSON.stringify({ notifyDesktop: true }));
    n.notify(q());
    expect(shown).toHaveLength(1);
  });
  it("CONVENO_NOTIFY=0 forces it off", () => {
    const { n, shown } = make({ env: { ...linuxEnv, CONVENO_NOTIFY: "0" } });
    n.notify(q());
    expect(shown).toHaveLength(0);
  });
  it("stays quiet under CI with the real runner, never spawning", () => {
    const n = createNotifier({
      settingsPath: settings,
      env: { ...linuxEnv, CI: "true" },
      platform: "linux",
      onPath: () => true,
    });
    expect(() => n.notify(q())).not.toThrow();
  });
  it("skips Linux without a display or notify-send", () => {
    const a = make({ env: { PATH: "" } });
    a.n.notify(q());
    expect(a.shown).toHaveLength(0);
    const b = make({ onPath: () => false });
    b.n.notify(q());
    expect(b.shown).toHaveLength(0);
  });
  it("never throws when the runner does, and logs once", () => {
    const onError = vi.fn();
    const n = createNotifier({
      settingsPath: settings,
      env: linuxEnv,
      platform: "linux",
      onPath: () => true,
      run: () => {
        throw new Error("boom");
      },
      onError,
    });
    expect(() => {
      n.notify(q());
      vi.advanceTimersByTime(NOTIFY_WINDOW_MS + 1);
      n.notify(q());
    }).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

const nasty = `He said "hi" & <b>bye</b>\nline two 'x' \\ é 日本 🎉`;

describe("commands", () => {
  it("linux: argv only, markup escaped, -- before text", () => {
    const c = commandFor("linux", "Conveno", nasty);
    expect(c.cmd).toBe("notify-send");
    expect(c.args.slice(0, 2)).toEqual(["--app-name=Conveno", "--"]);
    expect(c.args[3]).toContain("&amp;");
    expect(c.args[3]).toContain("&lt;b&gt;");
    expect(c.args[3]).not.toContain("\n");
    expect(c.args[3]).toContain("日本");
    expect(commandFor("linux", "C", "-rf").args.at(-1)).toBe("-rf");
  });
  it("macOS: escapes quotes and backslashes in the AppleScript literal", () => {
    const c = commandFor("darwin", "Conveno", nasty);
    expect(c.cmd).toBe("osascript");
    expect(c.args[0]).toBe("-e");
    expect(c.args).toHaveLength(2);
    expect(c.args[1]).toContain('\\"hi\\"');
    expect(c.args[1]).toContain("\\\\");
    expect(c.args[1]).not.toContain("\n");
    expect(appleScriptString('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
  it("windows: hidden PowerShell with an encoded script, XML escaped", () => {
    const c = commandFor("win32", "Conveno", nasty);
    expect(c.cmd).toBe("powershell.exe");
    expect(c.args.slice(0, 4)).toEqual(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden"]);
    expect(c.args[4]).toBe("-EncodedCommand");
    expect(c.args).toHaveLength(6);
    const script = Buffer.from(c.args[5] as string, "base64").toString("utf16le");
    expect(script).toContain("Windows.UI.Notifications.ToastNotificationManager");
    expect(script).toContain("&amp;");
    expect(script).toContain("&lt;b&gt;");
    expect(script).toContain("日本");
    // Apostrophes become &apos;, so the single-quoted PowerShell string cannot be closed early.
    expect(script).toContain("&apos;x&apos;");
    expect(script.match(/LoadXml\('(.*)'\)/)?.[1]).not.toContain("'");
  });
  it("xmlEscape and toastScript cover the markup characters", () => {
    expect(xmlEscape(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&apos;");
    expect(toastScript("t", "a<b")).toContain("a&lt;b");
  });

  it("doubles typographic quotes too, which also end a PowerShell single-quoted string", () => {
    const script = toastScript("Conveno", "it\u2019s done\u2018); Remove-Item x; (\u2019");
    const lit = script.split("\n").find((l) => l.startsWith("$doc.LoadXml(")) ?? "";
    expect(lit).toContain("\u2019\u2019s done\u2018\u2018");
    expect(lit).not.toMatch(/[^\u2018\u2019]\u2019[^\u2018\u2019]/);
  });
});
