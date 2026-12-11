import { createHash } from "node:crypto";
import type { NeedAnswer, NeedOption } from "@conveno/protocol";
import { isObject, type JsonObject } from "./json-file.js";

/**
 * "Needs you" for Claude Code. A PermissionRequest hook fires the moment Claude Code asks the person
 * (a tool permission, an AskUserQuestion question, leaving plan mode) and its dialog shows at the
 * same time, so the hook can wait for an answer from Conveno's screen while the window still works.
 * Checked in Claude Code 2.1.334: an answer in the window wins and the hook's later output is
 * ignored; a hook that reaches its `timeout` is killed and the dialog stays.
 *
 * An inbox message is never taken as the person's answer (Claude Code frames it as from another
 * session), so questions are answered here too: `updatedInput.answers`, as the hooks docs describe.
 * An MCP elicitation form cannot be answered this way (its hook runs before the form shows), so it
 * is shown as waiting in the window only.
 */

/** What Conveno asks the daemon to show (`needs.set`'s `need`, without the session). */
export interface ClaudeNeed {
  id: string;
  kind: "permission" | "question";
  text: string;
  options?: NeedOption[];
  allowText?: boolean;
  tool?: string;
  answerable: "here" | "in-window";
}

/** The `decision` object of a PermissionRequest hook's output. */
export type PermissionDecision =
  | {
      behavior: "allow";
      updatedInput?: JsonObject;
      updatedPermissions?: unknown[];
    }
  | { behavior: "deny"; message: string };

const TEXT_MAX = 2_000;
const TOOL_MAX = 200;
/** Fixed ids for needs a Notification hook sets: Claude Code gives no tool call to key them by. */
export const PROMPT_NEED_ID = "cc-prompt";
export const ELICITATION_NEED_ID = "cc-elicitation";
/** What Claude reads when the person says no from Conveno's screen. */
export const DENIED_HERE = "The user said no from Conveno's screen.";

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 3)}...` : s);

/**
 * A subagent's need id starts with this: a background subagent's prompt can outlive the main
 * turn, so the turn's end leaves it (the daemon checks the same prefix).
 */
export const SUBAGENT_NEED_PREFIX = "cc-agent-";

/**
 * One id per tool call: the tool name and its input. PermissionRequest carries no `tool_use_id`, but
 * PostToolUse carries the same name and input, so it clears the same need.
 */
export function needIdFor(toolName: string, toolInput: unknown, subagent = false): string {
  const h = createHash("sha256")
    .update(toolName)
    .update("\0")
    .update(JSON.stringify(toolInput ?? null))
    .digest("hex");
  return `${subagent ? SUBAGENT_NEED_PREFIX : "cc-"}${h.slice(0, 32)}`;
}

/** A short name for the tool call, such as `Bash` or `edit src/a.ts`. */
function toolLabel(name: string, input: JsonObject): string {
  const file = str(input.file_path) ?? str(input.notebook_path);
  if (file && /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) {
    return clip(`${name === "Write" ? "write" : "edit"} ${file}`, TOOL_MAX);
  }
  return clip(name, TOOL_MAX);
}

/** What the person reads for a tool permission. */
function permissionText(name: string, input: JsonObject): string {
  const command = str(input.command);
  const description = str(input.description);
  if (name === "Bash" && command) {
    return clip(description ? `${description}\n${command}` : command, TEXT_MAX);
  }
  const file = str(input.file_path) ?? str(input.notebook_path);
  if (file) return clip(`${name} ${file}`, TEXT_MAX);
  const url = str(input.url);
  if (url) return clip(`${name} ${url}`, TEXT_MAX);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return clip(mcp ? `Use ${mcp[2]} from ${mcp[1]}` : `Use ${name}`, TEXT_MAX);
}

interface Question {
  question: string;
  options: string[];
  multiSelect: boolean;
}

function questionsOf(input: JsonObject): Question[] {
  const qs = Array.isArray(input.questions) ? input.questions : [];
  return qs.filter(isObject).flatMap((q) => {
    const question = str(q.question);
    if (!question) return [];
    const options = (Array.isArray(q.options) ? q.options : [])
      .map((o) => (isObject(o) ? str(o.label) : undefined))
      .filter((l): l is string => l !== undefined);
    return [{ question, options, multiSelect: q.multiSelect === true }];
  });
}

/** Room for every option of one question (and none past the daemon's limit of 12). */
const OPTIONS_MAX = 12;

/**
 * The need a PermissionRequest input stands for. Null for input that is not a tool call. An
 * AskUserQuestion with one single-choice question can be answered here; several questions or a
 * multiple choice only in the window.
 */
export function needForPermission(input: unknown): ClaudeNeed | null {
  if (!isObject(input)) return null;
  const name = str(input.tool_name);
  if (!name) return null;
  const toolInput = isObject(input.tool_input) ? input.tool_input : {};
  // `agent_id` is set only inside a subagent.
  const id = needIdFor(name, input.tool_input, str(input.agent_id) !== undefined);
  if (name === "AskUserQuestion") {
    const qs = questionsOf(toolInput);
    const [only] = qs;
    if (qs.length === 1 && only && !only.multiSelect && only.options.length <= OPTIONS_MAX) {
      return {
        id,
        kind: "question",
        text: clip(only.question, TEXT_MAX),
        options: only.options.map((label, i) => ({
          id: `o${i}`,
          label: clip(label, 200),
          effect: "other",
        })),
        allowText: true,
        answerable: "here",
      };
    }
    const text = qs.map((q) => q.question).join("\n") || "Claude has a question";
    return { id, kind: "question", text: clip(text, TEXT_MAX), answerable: "in-window" };
  }
  const suggestions = Array.isArray(input.permission_suggestions)
    ? input.permission_suggestions
    : [];
  const text =
    name === "ExitPlanMode"
      ? clip(`Leave plan mode and start on the plan${planHead(toolInput)}`, TEXT_MAX)
      : permissionText(name, toolInput);
  return {
    id,
    kind: "permission",
    text,
    tool: toolLabel(name, toolInput),
    options: [
      { id: "yes", label: "Yes", effect: "allow_once" },
      ...(suggestions.length > 0 && name !== "ExitPlanMode"
        ? [{ id: "always", label: "Yes, and don't ask again", effect: "allow_always" as const }]
        : []),
      { id: "no", label: "No", effect: "deny" },
    ],
    answerable: "here",
  };
}

const planHead = (input: JsonObject): string => {
  const plan = str(input.plan);
  return plan ? `:\n${plan}` : "";
};

/**
 * The hook's decision for the person's answer, or null when the answer does not fit the need (the
 * window then decides). `allow_always` applies Claude Code's own suggestions, the ones its dialog
 * offers as "don't ask again".
 */
export function decisionFor(
  input: unknown,
  need: ClaudeNeed,
  answer: NeedAnswer,
): PermissionDecision | null {
  if (!isObject(input)) return null;
  const name = str(input.tool_name);
  const toolInput = isObject(input.tool_input) ? input.tool_input : {};
  if (need.kind === "question") {
    const [q] = questionsOf(toolInput);
    if (!q) return null;
    const picked = need.options?.find((o) => o.id === answer.optionId)?.label;
    // A typed reply is the person's own words (the tool's "Other"): it wins over a choice.
    const text = answer.text?.trim() || picked;
    if (!text) return null;
    return {
      behavior: "allow",
      updatedInput: { ...toolInput, answers: { [q.question]: text } },
    };
  }
  const effect = need.options?.find((o) => o.id === answer.optionId)?.effect;
  if (effect === "deny") return { behavior: "deny", message: DENIED_HERE };
  if (effect !== "allow_once" && effect !== "allow_always") return null;
  const suggestions = Array.isArray(input.permission_suggestions)
    ? input.permission_suggestions
    : [];
  return {
    behavior: "allow",
    // Leaving plan mode needs its input back with the allow (hooks docs).
    ...(name === "ExitPlanMode" ? { updatedInput: toolInput } : {}),
    ...(effect === "allow_always" && suggestions.length > 0
      ? { updatedPermissions: suggestions }
      : {}),
  };
}

/** The need a Notification hook stands for: a prompt the window shows. Null for other types. */
export function needForNotification(input: unknown): ClaudeNeed | null {
  if (!isObject(input)) return null;
  const type = str(input.notification_type);
  const message = clip(str(input.message) ?? "Claude Code is waiting for you", TEXT_MAX);
  if (type === "permission_prompt") {
    return { id: PROMPT_NEED_ID, kind: "permission", text: message, answerable: "in-window" };
  }
  if (type === "elicitation_dialog") {
    return { id: ELICITATION_NEED_ID, kind: "question", text: message, answerable: "in-window" };
  }
  return null;
}
