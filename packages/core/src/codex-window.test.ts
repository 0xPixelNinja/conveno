import { describe, expect, it } from "vitest";
import {
  codexResumedThreads,
  codexResumeId,
  codexWindowOpen,
  isCodexWindow,
} from "./codex-window.js";
import { type ProcessIo, readProcessList, sharedProcessList } from "./process-info.js";

describe("isCodexWindow", () => {
  it("counts the terminal app, a resume and the npm launcher, on any OS", () => {
    for (const c of [
      "/usr/local/bin/codex",
      "codex resume 019a255b",
      "/root/.nvm/versions/node/v22/lib/node_modules/@openai/codex/vendor/x86_64/codex/codex --model gpt-5",
      "node /usr/lib/node_modules/@openai/codex/bin/codex.js",
      'C:\\Users\\a\\AppData\\Roaming\\npm\\codex.exe "fix the tests"',
    ]) {
      expect(isCodexWindow(c), c).toBe(true);
    }
  });

  it("does not count the shared server, MCP, hook or queue commands, or other programs", () => {
    for (const c of [
      "/usr/local/bin/codex app-server --listen unix://",
      "codex app-server proxy",
      "codex mcp-server",
      "codex exec fix it",
      "codex queue --thread abc --message=hi",
      'node "C:\\x\\dist\\bin.js" "mcp" "--cli" "codex"',
      "node /x/dist/bin.js hook codex SessionEnd",
      "vim codex.txt",
      "",
    ]) {
      expect(isCodexWindow(c), c).toBe(false);
    }
  });

  it("looks only at the subcommand: a prompt or an option value may hold any word", () => {
    for (const argv of [
      ["/usr/bin/codex", "review and apply the fix"],
      ["/usr/bin/codex", "--profile", "debug"],
      ["/usr/bin/codex", "-p", "exec"],
      ["/usr/bin/codex", "-c", "model=login", "fix the login page"],
      ["/usr/bin/codex", "-C", "/srv/app", "--model=gpt-5", "apply the patch"],
      ["/usr/bin/codex", "resume", "--last"],
      ["/usr/bin/codex", "fork", "--last"],
      ["/usr/bin/codex", "--", "exec"],
      ["node", "/x/@openai/codex/bin/codex.js", "--profile", "mcp"],
    ]) {
      expect(isCodexWindow(argv), argv.join(" ")).toBe(true);
    }
    for (const argv of [
      ["/usr/bin/codex", "exec", "review and apply"],
      ["/usr/bin/codex", "--profile", "work", "review"],
      ["/usr/bin/codex", "-c", "x=1", "app-server", "--listen", "unix://"],
      ["/usr/bin/codex", "agents"],
    ]) {
      expect(isCodexWindow(argv), argv.join(" ")).toBe(false);
    }
    // A command line from Windows keeps a quoted prompt together.
    expect(isCodexWindow('C:\\npm\\codex.exe "review and apply the fix"')).toBe(true);
    expect(isCodexWindow("C:\\npm\\codex.exe --profile debug")).toBe(true);
  });

  it("reads the resumed conversation only from `codex resume`", () => {
    const id = "019A255B-0000-7000-8000-000000000001";
    expect(codexResumeId(["/usr/bin/codex", "resume", id])).toBe(id.toLowerCase());
    expect(codexResumeId(["/usr/bin/codex", `resume ${id}`])).toBeUndefined();
    expect(codexResumeId(["/usr/bin/codex", "exec", "resume", id])).toBeUndefined();
  });
});

/** A Linux /proc with these processes, each command line kept as NUL-separated arguments. */
function procIo(rows: Array<[number, string[]]>): ProcessIo & { reads: number } {
  const io = {
    reads: 0,
    platform: "linux" as const,
    readDir: async (path: string) => {
      if (path !== "/proc") throw new Error("ENOENT");
      io.reads++;
      return ["self", "1", ...rows.map(([pid]) => String(pid))];
    },
    readFile: async (path: string) => {
      const pid = Number(/^\/proc\/(\d+)\/cmdline$/.exec(path)?.[1]);
      if (pid === 1) return "";
      const row = rows.find(([p]) => p === pid);
      if (!row) throw new Error("ENOENT");
      return `${row[1].join("\0")}\0`;
    },
    run: async () => null,
  };
  return io;
}

describe("the process list on Linux", () => {
  it("keeps each argument apart, so a window whose prompt names a subcommand counts", async () => {
    const io = procIo([
      [10, ["/x/codex", "app-server", "--listen", "unix://"]],
      [20, ["/x/codex", "review and apply the fix"]],
    ]);
    const list = await readProcessList(io);
    expect(list).toContainEqual({
      pid: 20,
      command: "/x/codex review and apply the fix",
      argv: ["/x/codex", "review and apply the fix"],
    });
    expect(list).toContainEqual({ pid: 1 });
    expect(await codexWindowOpen("/a", { io, cwdOf: async () => "/a" })).toBe(true);
    // The same window seen through `ps`, where the arguments are joined, is taken for `codex review`.
    expect(
      await codexWindowOpen("/a", {
        io: io2([[20, "/x/codex review and apply the fix"]]),
        cwdOf: async () => "/a",
      }),
    ).toBe(false);
  });

  it("counts a window for the folder `-C` names, outside the folder it was started in", async () => {
    const io = procIo([[20, ["/x/codex", "-C", "/srv/other", "go"]]]);
    const cwdOf = async () => "/home/me";
    expect(await codexWindowOpen("/srv/other", { io, cwdOf })).toBe(true);
    expect(await codexWindowOpen("/srv/third", { io, cwdOf })).toBe(false);
    const rel = procIo([[20, ["/x/codex", "--cd=../proj"]]]);
    expect(await codexWindowOpen("/home/proj", { io: rel, cwdOf })).toBe(true);
  });

  it("finds resumed conversations from the argument list", async () => {
    const id = "019a255b-0000-7000-8000-000000000001";
    const io = procIo([
      [20, ["/x/codex", "resume", id]],
      [21, ["/x/codex", "exec", "resume", id]],
    ]);
    expect(await codexResumedThreads({ io })).toEqual([id]);
  });

  it("reads the table once for checks that share a list", async () => {
    const io = procIo([[20, ["/x/codex"]]]);
    let t = 0;
    const list = sharedProcessList(io, 2_000, 5_000, () => t);
    const o = { io, list, cwdOf: async () => "/a" };
    expect(await codexWindowOpen("/a", o)).toBe(true);
    expect(await codexWindowOpen("/b", o)).toBe(false);
    expect(await codexResumedThreads(o)).toEqual([]);
    expect(io.reads).toBe(1);
    t = 5_000;
    await codexWindowOpen("/a", o);
    expect(io.reads).toBe(2);
  });
});

function io2(rows: Array<[number, string]>): ProcessIo {
  return {
    platform: "linux",
    readFile: async () => {
      throw new Error("ENOENT");
    },
    run: async () => rows.map(([pid, cmd]) => `${pid} 1 ${cmd}`).join("\n"),
  };
}

function io(rows: Array<[number, string]>): ProcessIo {
  return {
    platform: "linux",
    readFile: async () => {
      throw new Error("ENOENT");
    },
    run: async () => rows.map(([pid, cmd]) => `${pid} 1 ${cmd}`).join("\n"),
  };
}

describe("codexWindowOpen", () => {
  const server = [10, "/x/codex app-server --listen unix://"] as [number, string];
  const tui = [20, "/x/codex"] as [number, string];

  it("is false when only the shared server runs: the window quit", async () => {
    expect(await codexWindowOpen("/a", { io: io([server]) })).toBe(false);
  });

  it("is true for the folder a window works in or one near it, false for another project", async () => {
    const cwdOf = async () => "/a/";
    const o = { io: io([server, tui]), cwdOf };
    expect(await codexWindowOpen("/a", o)).toBe(true);
    expect(await codexWindowOpen("/a/sub/dir", o)).toBe(true);
    expect(await codexWindowOpen("/b", o)).toBe(false);
    expect(await codexWindowOpen("/ab", o)).toBe(false);
  });

  it("counts a window whose folder cannot be read for every folder", async () => {
    expect(await codexWindowOpen("/b", { io: io([tui]), cwdOf: async () => undefined })).toBe(true);
  });

  it("says nothing when the process table cannot be read", async () => {
    const bad: ProcessIo = {
      platform: "linux",
      readFile: async () => {
        throw new Error("x");
      },
      run: async () => {
        throw new Error("x");
      },
    };
    expect(await codexWindowOpen("/a", { io: bad })).toBeUndefined();
  });
});
