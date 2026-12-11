import { describe, expect, it } from "vitest";
import {
  type ClaudeNeed,
  DENIED_HERE,
  decisionFor,
  ELICITATION_NEED_ID,
  needForNotification,
  needForPermission,
  needIdFor,
  PROMPT_NEED_ID,
} from "./needs.js";

const perm = (tool_name: string, tool_input: unknown, extra: object = {}) => ({
  hook_event_name: "PermissionRequest",
  tool_name,
  tool_input,
  ...extra,
});
const must = (input: unknown): ClaudeNeed => {
  const n = needForPermission(input);
  if (!n) throw new Error("no need");
  return n;
};
const suggestions = [
  { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "ls:*" }], behavior: "allow" },
];
const ask = (over: object = {}) => ({
  questions: [
    {
      question: "Which db?",
      header: "DB",
      multiSelect: false,
      options: [{ label: "Postgres", description: "x" }, { label: "SQLite" }],
      ...over,
    },
  ],
});

describe("needIdFor", () => {
  it("is cc- plus 32 hex characters", () => {
    expect(needIdFor("Bash", { command: "ls" })).toMatch(/^cc-[0-9a-f]{32}$/);
    expect(needIdFor("Bash", { command: "ls" }, true)).toMatch(/^cc-agent-[0-9a-f]{32}$/);
  });
  it("is stable and differs by tool name and by input", () => {
    const a = needIdFor("Bash", { command: "ls" });
    expect(needIdFor("Bash", { command: "ls" })).toBe(a);
    expect(needIdFor("Bash", { command: "pwd" })).not.toBe(a);
    expect(needIdFor("Write", { command: "ls" })).not.toBe(a);
  });
  it("does not mix the name into the input", () => {
    expect(needIdFor("ab", "c")).not.toBe(needIdFor("a", "bc"));
  });
  it("treats undefined input like null", () => {
    expect(needIdFor("X", undefined)).toBe(needIdFor("X", null));
  });
});

describe("needForPermission", () => {
  it("is null for input that is not a tool call", () => {
    for (const bad of [null, undefined, "x", 3, [], {}, { tool_name: "" }, { tool_name: 4 }]) {
      expect(needForPermission(bad)).toBeNull();
    }
  });

  it("shows a Bash command with its description above it", () => {
    const input = perm("Bash", { command: "rm -rf build", description: "Clean the build" });
    expect(needForPermission(input)).toEqual({
      id: needIdFor("Bash", input.tool_input),
      kind: "permission",
      text: "Clean the build\nrm -rf build",
      tool: "Bash",
      options: [
        { id: "yes", label: "Yes", effect: "allow_once" },
        { id: "no", label: "No", effect: "deny" },
      ],
      answerable: "here",
    });
  });

  it("shows the bare command without a description", () => {
    expect(must(perm("Bash", { command: "ls" })).text).toBe("ls");
  });

  it("falls back to 'Use <tool>' when nothing describes the call", () => {
    expect(must(perm("Bash", {})).text).toBe("Use Bash");
    expect(must(perm("Task", { prompt: "x" })).text).toBe("Use Task");
    expect(must(perm("Task", null)).text).toBe("Use Task");
  });

  it("shows an MCP tool as the tool and its server", () => {
    expect(must(perm("mcp__conveno__send", {})).text).toBe("Use send from conveno");
    expect(must(perm("mcp__my_server__do__it", {})).text).toBe("Use do__it from my_server");
  });

  it("labels edits and writes with the file", () => {
    const edit = must(perm("Edit", { file_path: "src/a.ts", old_string: "a", new_string: "b" }));
    expect(edit.tool).toBe("edit src/a.ts");
    expect(edit.text).toBe("Edit src/a.ts");
    expect(must(perm("MultiEdit", { file_path: "src/a.ts" })).tool).toBe("edit src/a.ts");
    expect(must(perm("Write", { file_path: "src/b.ts", content: "x" })).tool).toBe(
      "write src/b.ts",
    );
    const nb = must(perm("NotebookEdit", { notebook_path: "n.ipynb" }));
    expect(nb.tool).toBe("edit n.ipynb");
    expect(nb.text).toBe("NotebookEdit n.ipynb");
  });

  it("uses the plain tool name for a file tool that is not an edit", () => {
    const read = must(perm("Read", { file_path: "/etc/hosts" }));
    expect(read.tool).toBe("Read");
    expect(read.text).toBe("Read /etc/hosts");
  });

  it("shows a url", () => {
    expect(must(perm("WebFetch", { url: "https://example.com" })).text).toBe(
      "WebFetch https://example.com",
    );
  });

  it("clips long text to 2000 characters and the tool label to 200", () => {
    const n = must(perm("Bash", { command: "x".repeat(5_000) }));
    expect(n.text).toHaveLength(2_000);
    expect(n.text.endsWith("...")).toBe(true);
    const long = must(perm("Edit", { file_path: `/${"d/".repeat(300)}f.ts` }));
    expect(long.tool).toHaveLength(200);
    expect(must(perm("Bash", { command: "x".repeat(2_000) })).text).toHaveLength(2_000);
  });

  it("offers always only when Claude Code suggests a rule", () => {
    const ids = (n: ClaudeNeed) => n.options?.map((o) => o.id);
    expect(ids(must(perm("Bash", { command: "ls" })))).toEqual(["yes", "no"]);
    expect(ids(must(perm("Bash", { command: "ls" }, { permission_suggestions: [] })))).toEqual([
      "yes",
      "no",
    ]);
    const n = must(perm("Bash", { command: "ls" }, { permission_suggestions: suggestions }));
    expect(n.options).toEqual([
      { id: "yes", label: "Yes", effect: "allow_once" },
      { id: "always", label: "Yes, and don't ask again", effect: "allow_always" },
      { id: "no", label: "No", effect: "deny" },
    ]);
  });

  it("ignores permission_suggestions that are not a list", () => {
    const n = must(perm("Bash", { command: "ls" }, { permission_suggestions: "yes" }));
    expect(n.options?.map((o) => o.id)).toEqual(["yes", "no"]);
  });

  it("describes leaving plan mode, never offering always", () => {
    const n = must(
      perm("ExitPlanMode", { plan: "1. do it" }, { permission_suggestions: suggestions }),
    );
    expect(n.text).toBe("Leave plan mode and start on the plan:\n1. do it");
    expect(n.tool).toBe("ExitPlanMode");
    expect(n.options?.map((o) => o.id)).toEqual(["yes", "no"]);
    expect(must(perm("ExitPlanMode", {})).text).toBe("Leave plan mode and start on the plan");
    expect(must(perm("ExitPlanMode", { plan: "x".repeat(4_000) })).text).toHaveLength(2_000);
  });

  describe("AskUserQuestion", () => {
    it("one single-select question is answerable here, with options o0..oN", () => {
      const input = perm("AskUserQuestion", ask());
      expect(needForPermission(input)).toEqual({
        id: needIdFor("AskUserQuestion", input.tool_input),
        kind: "question",
        text: "Which db?",
        options: [
          { id: "o0", label: "Postgres", effect: "other" },
          { id: "o1", label: "SQLite", effect: "other" },
        ],
        allowText: true,
        answerable: "here",
      });
    });

    it("allows exactly 12 options and sends more to the window", () => {
      const opts = (n: number) =>
        Array.from({ length: n }, (_, i) => ({ label: `opt${i}`, description: "" }));
      const twelve = must(perm("AskUserQuestion", ask({ options: opts(12) })));
      expect(twelve.answerable).toBe("here");
      expect(twelve.options).toHaveLength(12);
      expect(twelve.options?.[11]?.id).toBe("o11");
      const thirteen = must(perm("AskUserQuestion", ask({ options: opts(13) })));
      expect(thirteen.answerable).toBe("in-window");
      expect(thirteen.options).toBeUndefined();
    });

    it("skips options without a label and clips a long label", () => {
      const n = must(
        perm(
          "AskUserQuestion",
          ask({
            options: [{ label: "a" }, { description: "no label" }, "x", { label: "y".repeat(300) }],
          }),
        ),
      );
      expect(n.options?.map((o) => o.id)).toEqual(["o0", "o1"]);
      expect(n.options?.[1]?.label).toHaveLength(200);
    });

    it("a multi-select question is answerable in the window only", () => {
      const n = must(perm("AskUserQuestion", ask({ multiSelect: true })));
      expect(n).toMatchObject({ kind: "question", text: "Which db?", answerable: "in-window" });
      expect(n.options).toBeUndefined();
      expect(n.allowText).toBeUndefined();
    });

    it("several questions are answerable in the window, joined by newlines", () => {
      const q = (question: string) => ({ question, options: [{ label: "a" }] });
      const n = must(perm("AskUserQuestion", { questions: [q("One?"), q("Two?")] }));
      expect(n).toMatchObject({ kind: "question", text: "One?\nTwo?", answerable: "in-window" });
    });

    it("no usable question still shows that Claude has one", () => {
      for (const input of [{}, { questions: [] }, { questions: [{ options: [] }, 4] }]) {
        expect(must(perm("AskUserQuestion", input))).toMatchObject({
          kind: "question",
          text: "Claude has a question",
          answerable: "in-window",
        });
      }
    });

    it("a question without options can be answered with text", () => {
      const n = must(perm("AskUserQuestion", { questions: [{ question: "Name?" }] }));
      expect(n).toMatchObject({ answerable: "here", options: [], allowText: true });
    });

    it("clips a long question", () => {
      expect(must(perm("AskUserQuestion", ask({ question: "q".repeat(3_000) }))).text).toHaveLength(
        2_000,
      );
    });
  });
});

describe("decisionFor", () => {
  const bash = perm("Bash", { command: "ls" }, { permission_suggestions: suggestions });
  const answer = (optionId?: string, text?: string) => ({
    ...(optionId ? { optionId } : {}),
    ...(text ? { text } : {}),
  });

  it("allows once with a bare allow", () => {
    expect(decisionFor(bash, must(bash), answer("yes"))).toEqual({ behavior: "allow" });
  });

  it("applies Claude Code's suggestions for always", () => {
    expect(decisionFor(bash, must(bash), answer("always"))).toEqual({
      behavior: "allow",
      updatedPermissions: suggestions,
    });
  });

  it("denies with the message Claude reads", () => {
    expect(decisionFor(bash, must(bash), answer("no"))).toEqual({
      behavior: "deny",
      message: DENIED_HERE,
    });
    expect(DENIED_HERE).toContain("Conveno");
  });

  it("is null for an option the need does not have, or no option", () => {
    expect(decisionFor(bash, must(bash), answer("maybe"))).toBeNull();
    expect(decisionFor(bash, must(bash), answer(undefined, "free text"))).toBeNull();
    // `always` was not offered without suggestions.
    const plain = perm("Bash", { command: "ls" });
    expect(decisionFor(plain, must(plain), answer("always"))).toBeNull();
  });

  it("an allow_always option with no suggestions left is a plain allow", () => {
    const need = must(bash);
    expect(decisionFor(perm("Bash", { command: "ls" }), need, answer("always"))).toEqual({
      behavior: "allow",
    });
  });

  it("leaving plan mode carries the tool input back", () => {
    const input = perm("ExitPlanMode", { plan: "p" });
    expect(decisionFor(input, must(input), answer("yes"))).toEqual({
      behavior: "allow",
      updatedInput: { plan: "p" },
    });
    expect(decisionFor(input, must(input), answer("no"))).toEqual({
      behavior: "deny",
      message: DENIED_HERE,
    });
  });

  it("is null when the input is not an object", () => {
    expect(decisionFor(null, must(bash), answer("yes"))).toBeNull();
  });

  describe("questions", () => {
    const qInput = ask();
    const input = perm("AskUserQuestion", qInput);
    const need = must(input);
    it("answers with the label of the picked option, keeping the rest of the input", () => {
      expect(decisionFor(input, need, answer("o1"))).toEqual({
        behavior: "allow",
        updatedInput: { ...qInput, answers: { "Which db?": "SQLite" } },
      });
    });
    it("answers with typed text, trimmed", () => {
      expect(decisionFor(input, need, answer(undefined, "  MySQL \n"))).toEqual({
        behavior: "allow",
        updatedInput: { ...qInput, answers: { "Which db?": "MySQL" } },
      });
    });
    it("takes the typed reply over the picked option", () => {
      const d = decisionFor(input, need, answer("o0", "other"));
      expect(d).toMatchObject({ updatedInput: { answers: { "Which db?": "other" } } });
    });
    it("is null for an unknown option without text, or blank text", () => {
      expect(decisionFor(input, need, answer("o9"))).toBeNull();
      expect(decisionFor(input, need, answer(undefined, "   "))).toBeNull();
      expect(decisionFor(input, need, {})).toBeNull();
    });
    it("an unknown option with text uses the text", () => {
      expect(decisionFor(input, need, answer("o9", "Redis"))).toMatchObject({
        updatedInput: { answers: { "Which db?": "Redis" } },
      });
    });
    it("is null when the input holds no question", () => {
      expect(decisionFor(perm("AskUserQuestion", {}), need, answer("o0"))).toBeNull();
    });
  });
});

describe("needForNotification", () => {
  it("a permission prompt is a window-only permission with a fixed id", () => {
    expect(
      needForNotification({ notification_type: "permission_prompt", message: "Claude needs you" }),
    ).toEqual({
      id: PROMPT_NEED_ID,
      kind: "permission",
      text: "Claude needs you",
      answerable: "in-window",
    });
    expect(PROMPT_NEED_ID).toBe("cc-prompt");
  });
  it("an elicitation dialog is a window-only question with a fixed id", () => {
    expect(
      needForNotification({ notification_type: "elicitation_dialog", message: "Fill the form" }),
    ).toEqual({
      id: ELICITATION_NEED_ID,
      kind: "question",
      text: "Fill the form",
      answerable: "in-window",
    });
    expect(ELICITATION_NEED_ID).toBe("cc-elicitation");
  });
  it("has default text without a message and clips a long one", () => {
    expect(needForNotification({ notification_type: "permission_prompt" })?.text).toBe(
      "Claude Code is waiting for you",
    );
    expect(
      needForNotification({ notification_type: "permission_prompt", message: "m".repeat(3_000) })
        ?.text,
    ).toHaveLength(2_000);
  });
  it("is null for other types and bad input", () => {
    for (const t of ["idle_prompt", "auth_success", "", undefined, 5]) {
      expect(needForNotification({ notification_type: t, message: "x" })).toBeNull();
    }
    for (const bad of [null, undefined, "x", []]) expect(needForNotification(bad)).toBeNull();
  });
});
