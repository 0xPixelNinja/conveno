import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createWmiWalker,
  MAX_ANCESTORS,
  type ProcessIo,
  readAncestry,
  WINDOWS_WALK_JSCRIPT,
} from "./process-info.js";

const SHIM = String.raw`C:\npm\conveno.cmd`;
const ROWS = [
  `410 405 C:\\WINDOWS\\system32\\cmd.exe /d /s /c ""${SHIM}" hook claude Stop"`,
  "405 300 bash -c conveno hook claude Stop",
  String.raw`300 200 C:\npm\claude.exe`,
].join("\r\n");

/** Windows OS access with no query of its own: every spawn is recorded and answers nothing. */
function winIo(over: Partial<ProcessIo> = {}) {
  const spawned: string[] = [];
  const io: ProcessIo = {
    platform: "win32",
    readFile: async () => {
      throw new Error("ENOENT");
    },
    run: async (file) => {
      spawned.push(file);
      return null;
    },
    jscript: async () => {
      spawned.push("cscript");
      return null;
    },
    ...over,
  };
  return { io, spawned };
}

describe("readAncestry through a running query helper (Windows)", () => {
  it("walks from the parent with one request and starts no process", async () => {
    const asked: [number, number][] = [];
    const { io, spawned } = winIo({
      walk: async (pid, max) => {
        asked.push([pid, max]);
        return ROWS;
      },
    });
    const a = await readAncestry({ pid: 510, ppid: 410, io });
    expect(asked).toEqual([[410, MAX_ANCESTORS]]);
    expect(a.pids).toEqual([410, 405, 300, 200]);
    expect(a.hostPid).toBe(300);
    expect(a.complete).toBe(true);
    expect(spawned).toEqual([]);
  });

  it("keeps the direct-parent fallback, marked incomplete, when the helper does not answer", async () => {
    const { io, spawned } = winIo({ walk: async () => null });
    const a = await readAncestry({ pid: 510, ppid: 410, io });
    expect(a.complete).toBe(false);
    expect(a.pids).toEqual([410]);
    expect(a.hostPid).toBe(410);
    expect(spawned).toEqual([]);
  });

  it("reads the whole table as before when there is no helper", async () => {
    const { io, spawned } = winIo({ jscript: async () => "410 300 cmd.exe\n300 200 claude.exe\n" });
    const a = await readAncestry({ pid: 510, ppid: 410, io });
    expect(a.complete).toBe(true);
    expect(a.pids).toEqual([410, 300, 200]);
    expect(spawned).toEqual([]);
  });
});

describe("WINDOWS_WALK_JSCRIPT", () => {
  it("reads requests from stdin, ends each answer with `--` and filters by one pid", () => {
    expect(WINDOWS_WALK_JSCRIPT).toContain("WScript.StdIn.ReadLine()");
    expect(WINDOWS_WALK_JSCRIPT).toContain('WScript.StdOut.WriteLine("--")');
    expect(WINDOWS_WALK_JSCRIPT).toContain("WHERE ProcessId = ");
    expect(WINDOWS_WALK_JSCRIPT).not.toContain('FROM Win32_Process")');
  });
});

describe("createWmiWalker", () => {
  /** A child whose stdout the test writes to, and whose stdin it reads. */
  function fakeChild() {
    const out = new PassThrough();
    const written: string[] = [];
    const child = Object.assign(new EventEmitter(), {
      stdout: out,
      stdin: Object.assign(new EventEmitter(), { write: (s: string) => void written.push(s) }),
      kill: vi.fn(),
      unref: () => undefined,
    });
    return { child, out, written };
  }

  const make = () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-walker-"));
    const children: ReturnType<typeof fakeChild>[] = [];
    const walker = createWmiWalker({
      scriptPath: join(dir, "walk.js"),
      spawnFn: () => {
        const c = fakeChild();
        children.push(c);
        return c.child as never;
      },
    });
    const done = () => {
      walker.close();
      rmSync(dir, { recursive: true, force: true });
    };
    /** Wait until `ready()` holds (the helper starts after an async file write). */
    const until = async (ready: () => boolean) => {
      for (let i = 0; i < 400 && !ready(); i++) await new Promise((r) => setTimeout(r, 5));
    };
    const lines = (n: number, k = 0) => (children[n]?.written.length ?? 0) > k;
    /** Start the helper and answer its warm-up request, as a running cscript would. */
    const heat = async (n = 0) => {
      expect(await walker.walk(410, 8, 1_000)).toBeNull();
      await until(() => lines(n));
      children[n]?.out.write("1 0 warm-up\n--\n");
      // The helper counts as running once the warm-up answer has been handled.
      await new Promise((r) => setTimeout(r, 30));
    };
    return { walker, children, done, until, lines, heat };
  };

  it("answers null at once and starts the helper in the background the first time", async () => {
    const { walker, children, done, until, lines } = make();
    try {
      const t0 = Date.now();
      expect(await walker.walk(410, 8, 1_000)).toBeNull();
      expect(Date.now() - t0).toBeLessThan(500);
      await until(() => lines(0));
      expect(children).toHaveLength(1);
      // A second call while it starts neither waits nor starts another.
      expect(await walker.walk(410, 8, 1_000)).toBeNull();
      expect(children).toHaveLength(1);
    } finally {
      done();
    }
  });

  it("sends one request line and returns the rows up to the `--` line once it runs", async () => {
    const { walker, children, done, until, lines, heat } = make();
    try {
      await heat();
      const p = walker.walk(410, 8, 1_000);
      await until(() => lines(0, 1));
      expect(children[0]?.written.at(-1)).toBe("410 8\n");
      children[0]?.out.write("410 405 cmd.exe\r\n405 300 bash\r\n--\r\n");
      expect(await p).toBe("410 405 cmd.exe\n405 300 bash");
      // The same helper answers the next request.
      const q = walker.walk(300, 3, 1_000);
      await until(() => lines(0, 2));
      expect(children).toHaveLength(1);
      expect(children[0]?.written.at(-1)).toBe("300 3\n");
      children[0]?.out.write("300 200 claude.exe\n--\n");
      expect(await q).toBe("300 200 claude.exe");
    } finally {
      done();
    }
  });

  it("answers null on a timeout and starts a fresh helper", async () => {
    const { walker, children, done, until, lines, heat } = make();
    try {
      await heat();
      expect(await walker.walk(410, 8, 40)).toBeNull();
      expect(children[0]?.child.kill).toHaveBeenCalled();
      // Cold again: the next call answers null and starts the second helper.
      expect(await walker.walk(410, 8, 1_000)).toBeNull();
      await until(() => lines(1));
      expect(children).toHaveLength(2);
    } finally {
      done();
    }
  });

  it("answers null when the helper dies mid-request", async () => {
    const { walker, children, done, until, lines, heat } = make();
    try {
      await heat();
      const p = walker.walk(410, 8, 1_000);
      await until(() => lines(0, 1));
      children[0]?.child.emit("exit", 1);
      expect(await p).toBeNull();
    } finally {
      done();
    }
  });

  it("refuses a pid that is not a positive integer without starting anything", async () => {
    const { walker, children, done } = make();
    try {
      expect(await walker.walk(0, 8, 100)).toBeNull();
      expect(await walker.walk(1.5, 8, 100)).toBeNull();
      expect(children).toHaveLength(0);
    } finally {
      done();
    }
  });
});
