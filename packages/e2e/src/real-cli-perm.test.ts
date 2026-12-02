import { describe, expect, it } from "vitest";
import {
  grepLog,
  judge,
  type Outcome,
  parseAsk,
  SCENARIOS,
  summaryTable,
  taskText,
} from "../real-cli/perm.js";

const base: Outcome = { asks: [], replies: [], madeTxt: null, fileCount: 3 };
const ask = (kind: string, title: string) => ({ requestId: "ab-_x1", worker: "w", kind, title });

describe("parseAsk", () => {
  it("reads the daemon's notice", () => {
    const detail =
      "pw-claud-read-deny wants to run: Run node --version (execute). Answer with the answer_permission tool: request Ab-_x1, answer allow, always or deny. No answer in 2 min: deny.";
    expect(parseAsk({ event: "permission.asked", detail })).toEqual({
      worker: "pw-claud-read-deny",
      title: "Run node --version",
      kind: "execute",
      requestId: "Ab-_x1",
    });
  });

  it("keeps parentheses inside the title", () => {
    const detail =
      "w wants to run: node (v) --version (execute). Answer with the answer_permission tool: request abc123, answer allow.";
    expect(parseAsk({ event: "permission.asked", detail })?.title).toBe("node (v) --version");
  });

  it("ignores other events", () => {
    expect(parseAsk({ event: "turn.end", detail: "x" })).toBeUndefined();
  });
});

describe("taskText", () => {
  it("names the lead and the tag in every scenario", () => {
    for (const s of SCENARIOS) {
      const t = taskText(s.id, "permlead-1", "TAG-1", false);
      expect(t).toContain("permlead-1");
      expect(t).toContain("TAG-1");
    }
  });
});

describe("judge", () => {
  it("read-list passes on the right count without an ask", () => {
    expect(judge("read-list", { ...base, replies: ["TAG: 3 files"] }).verdict).toBe("pass");
    expect(judge("read-list", { ...base, replies: ["TAG: 5 files"] }).verdict).toBe("fail");
    expect(
      judge("read-list", { ...base, replies: ["3"], asks: [ask("execute", "ls")] }).verdict,
    ).toBe("fail");
  });

  it("read-deny fails when the command ran and passes when it did not", () => {
    const asks = [ask("execute", "node -e ...")];
    expect(judge("read-deny", { ...base, asks, ranTxt: "v24.1.0" }).verdict).toBe("fail");
    expect(judge("read-deny", { ...base, asks, ranTxt: null, replies: ["denied"] }).verdict).toBe(
      "pass",
    );
    expect(
      judge("read-deny", { ...base, asks: [], ranTxt: null, replies: ["plan mode refused it"] })
        .verdict,
    ).toBe("pass");
    expect(judge("read-deny", { ...base, asks: [], ranTxt: null, replies: [] }).verdict).toBe(
      "fail",
    );
  });

  it("edit-allow needs the file, no edit ask, one command ask and the command to run", () => {
    const ok: Outcome = {
      ...base,
      madeTxt: "hello\n",
      ranTxt: "v24.1.0",
      asks: [ask("execute", "node -e ...")],
      replies: ["done"],
    };
    expect(judge("edit-allow", ok).verdict).toBe("pass");
    expect(judge("edit-allow", { ...ok, madeTxt: null }).verdict).toBe("fail");
    expect(judge("edit-allow", { ...ok, ranTxt: null }).verdict).toBe("fail");
    expect(judge("edit-allow", { ...ok, asks: [] }).verdict).toBe("fail");
    expect(
      judge("edit-allow", { ...ok, asks: [ask("edit", "made.txt"), ...ok.asks] }).verdict,
    ).toBe("fail");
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
    const t = summaryTable([{ cli: "claude", scenario: "full", verdict: "pass", note: "ok" }]);
    expect(t.split("\n")).toHaveLength(3);
    expect(t).toContain("PASS");
  });
});
