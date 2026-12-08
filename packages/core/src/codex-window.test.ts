import { describe, expect, it } from "vitest";
import { codexWindowOpen, isCodexWindow } from "./codex-window.js";
import type { ProcessIo } from "./process-info.js";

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
});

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
