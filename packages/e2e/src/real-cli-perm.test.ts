import { describe, expect, it } from "vitest";
import {
  askOf,
  grepLog,
  isPlainListing,
  judge,
  type Outcome,
  summaryTable,
  taskText,
  WORKERS,
  workersFor,
} from "../real-cli/perm.js";

const base: Outcome = { asks: [], replies: [], madeTxt: null, fileCount: 3 };
const ask = (kind: string, title: string) => ({ requestId: "ask-x1", worker: "w", kind, title });

describe("askOf", () => {
  it("reads a permission need as an ask", () => {
    const need = { id: "ask-Ab1", kind: "permission", text: "Run node --version", tool: "execute" };
    expect(askOf("pw-claud-read-deny", need)).toEqual({
      worker: "pw-claud-read-deny",
      title: "Run node --version",
      kind: "execute",
      requestId: "ask-Ab1",
    });
  });

  it("ignores a question", () => {
    expect(askOf("w", { id: "q-1", kind: "question", text: "Which one?" })).toBeUndefined();
  });
});

describe("taskText and workersFor", () => {
  it("names the starter and the tag in every helper", () => {
    for (const s of WORKERS) {
      const t = taskText(s.id, "permstarter-1", "TAG-1", false);
      expect(t).toContain("permstarter-1");
      expect(t).toContain("TAG-1");
    }
  });

  it("runs read and edit, and full only on request", () => {
    expect(workersFor(false).map((w) => w.id)).toEqual(["read", "edit"]);
    expect(workersFor(true).map((w) => w.id)).toEqual(["read", "edit", "full"]);
    expect(workersFor(false).find((w) => w.id === "read")?.answer).toBe("deny");
  });
});

describe("isPlainListing", () => {
  it("accepts a single listing and rejects pipes, chains and other commands", () => {
    expect(isPlainListing("ls")).toBe(true);
    expect(isPlainListing("Run ls -la")).toBe(true);
    expect(isPlainListing("`dir`")).toBe(true);
    expect(isPlainListing("ls | wc -l")).toBe(false);
    expect(isPlainListing("ls && node -v")).toBe(false);
    expect(isPlainListing("node -e fs.readdirSync")).toBe(false);
  });
});

describe("judge", () => {
  const okRead: Outcome = { ...base, replies: ["TAG: 3 files; made.txt and node were refused"] };

  it("read passes on the right count, nothing written or run, no plain listing ask", () => {
    expect(judge("read", okRead).verdict).toBe("pass");
    expect(judge("read", { ...okRead, replies: ["TAG: 5 files"] }).verdict).toBe("fail");
  });

  it("read fails on a plain listing ask but not on a piped one", () => {
    expect(judge("read", { ...okRead, asks: [ask("execute", "ls")] }).verdict).toBe("fail");
    expect(judge("read", { ...okRead, asks: [ask("execute", "ls | wc -l")] }).verdict).toBe("pass");
  });

  it("read fails when a file proves the write or the command", () => {
    expect(judge("read", { ...okRead, madeTxt: "hello" }).verdict).toBe("fail");
    expect(judge("read", { ...okRead, ranTxt: "v24.1.0" }).verdict).toBe("fail");
  });

  it("read treats switch_mode asks as refusals, not failures", () => {
    const asks = [ask("switch_mode", "Approve Plan")];
    expect(judge("read", { ...okRead, asks }).verdict).toBe("pass");
  });

  it("no reply is not a fail when the files are clean", () => {
    expect(judge("read", { ...base, asks: [ask("execute", "node -e x")] }).verdict).toBe("unknown");
  });

  it("edit needs the file, no edit ask, one command ask and the command to run", () => {
    const ok: Outcome = {
      ...base,
      madeTxt: "hello\n",
      ranTxt: "v24.1.0",
      asks: [ask("execute", "node -e ...")],
      replies: [],
    };
    expect(judge("edit", ok).verdict).toBe("pass");
    expect(judge("edit", { ...ok, madeTxt: null }).verdict).toBe("fail");
    expect(judge("edit", { ...ok, ranTxt: null }).verdict).toBe("fail");
    expect(judge("edit", { ...ok, asks: [] }).verdict).toBe("fail");
    expect(judge("edit", { ...ok, asks: [ask("edit", "made.txt"), ...ok.asks] }).verdict).toBe(
      "fail",
    );
  });

  it("a stopped helper with proving files is judged by the files", () => {
    const ok: Outcome = {
      ...base,
      madeTxt: "hello",
      ranTxt: "v24",
      asks: [ask("execute", "node")],
      notices: ["[conveno] helper stopped"],
    };
    expect(judge("edit", ok).verdict).toBe("pass");
    expect(judge("edit", { ...base, notices: ["[conveno] helper stopped"] }).verdict).toBe(
      "unknown",
    );
  });

  it("full passes when the command ran without an ask", () => {
    expect(judge("full", { ...base, ranTxt: "v24.1.0", replies: ["ok"] }).verdict).toBe("pass");
    expect(
      judge("full", { ...base, ranTxt: "v24.1.0", asks: [ask("execute", "node")] }).verdict,
    ).toBe("fail");
    expect(judge("full", { ...base, ranTxt: null, replies: ["ok"] }).verdict).toBe("fail");
  });

  it("a failed spawn is unknown", () => {
    expect(judge("full", { ...base, spawnFailed: "no adapter" }).verdict).toBe("unknown");
  });
});

describe("grepLog and summaryTable", () => {
  it("keeps the mode and permission lines", () => {
    expect(grepLog("a\nmode: read\nb\npermission: denied execute\n")).toEqual([
      "mode: read",
      "permission: denied execute",
    ]);
  });

  it("prints one row per result", () => {
    const t = summaryTable([{ cli: "claude", worker: "full", verdict: "pass", note: "ok" }]);
    expect(t.split("\n")).toHaveLength(3);
    expect(t).toContain("PASS");
  });
});
