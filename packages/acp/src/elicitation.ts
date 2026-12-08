// The agent's questions (`elicitation/create`, form mode) as a need the person answers on
// Conveno's screen. Only forms Conveno can show whole are taken: one field, or one choice plus its free-text
// "other" field. The rest are declined.
import type { CreateElicitationRequest, CreateElicitationResponse } from "@agentclientprotocol/sdk";
import { NEED_OPTIONS_MAX, NEED_TEXT_MAX, type NeedAnswer, type NeedsYou } from "@conveno/protocol";

type Field = {
  type?: string;
  title?: string | null;
  description?: string | null;
  enum?: string[] | null;
  oneOf?: { const: string; title: string }[] | null;
};

export interface FormNeed {
  text: string;
  options?: { id: string; label: string; effect: "other" }[];
  allowText: boolean;
  /** The person's answer as the `content` of an accepted elicitation, or null if it does not fit. */
  content(answer: NeedAnswer): Record<string, string | number | boolean> | null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

const OTHER_WORDS = /\b(other|custom)\b/i;
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A form of exactly two fields where one is a choice (enum or oneOf) and the other is a
 * plain-text "other" companion: its key is `<choice>_other` or `<choice>_custom`, or its
 * title or description says other or custom. Anything else is not a pair.
 */
function choiceWithOther(
  entries: [string, Field][],
): { choice: [string, Field]; other: string } | null {
  const isChoice = (f: Field) => f.type === "string" && !!(f.oneOf?.length || f.enum?.length);
  for (const [i, j] of [
    [0, 1],
    [1, 0],
  ] as const) {
    const choice = entries[i];
    const text = entries[j];
    if (!choice || !text || !isChoice(choice[1])) continue;
    const [tk, tf] = text;
    if (tf.type !== "string" || tf.oneOf || tf.enum) continue;
    const named = new RegExp(`^${escapeRe(choice[0])}[_-]?(other|custom)$`, "i");
    if (named.test(tk) || OTHER_WORDS.test(`${tf.title ?? ""} ${tf.description ?? ""}`)) {
      return { choice, other: tk };
    }
  }
  return null;
}

/** What to show for a form request, or null when Conveno cannot show it (the host declines). */
export function mapForm(p: CreateElicitationRequest): FormNeed | null {
  if (p.mode !== "form") return null;
  const props = (p as { requestedSchema?: { properties?: Record<string, Field> } }).requestedSchema
    ?.properties;
  const entries = Object.entries(props ?? {});
  const required = (p as { requestedSchema?: { required?: string[] } }).requestedSchema?.required;
  let only = entries[0];
  let other: string | undefined;
  if (entries.length === 2) {
    const pair = choiceWithOther(entries);
    if (!pair) return null;
    only = pair.choice;
    other = pair.other;
  } else if (entries.length !== 1) return null;
  if (!only) return null;
  const [key, field] = only;
  const label = field.title?.trim() || key;
  const note = field.description?.trim();
  const text = clip(
    [p.message.trim() || "The agent has a question.", note ? `${label}: ${note}` : ""]
      .filter(Boolean)
      .join("\n"),
    NEED_TEXT_MAX,
  );
  const choices =
    field.type === "string"
      ? (field.oneOf?.map((o) => ({
          id: o.const,
          label: o.title || o.const,
        })) ?? field.enum?.map((v) => ({ id: v, label: v })))
      : field.type === "boolean"
        ? [
            { id: "true", label: "Yes" },
            { id: "false", label: "No" },
          ]
        : undefined;
  if (choices) {
    if (choices.length === 0 || choices.length > NEED_OPTIONS_MAX) return null;
    return {
      text,
      options: choices.map((c) => ({
        ...c,
        label: clip(c.label, 200),
        effect: "other" as const,
      })),
      allowText: other !== undefined,
      content: (a) => {
        if (a.optionId !== undefined) {
          return {
            [key]: field.type === "boolean" ? a.optionId === "true" : a.optionId,
          };
        }
        // Typed text goes in the companion field; the choice is left out. If the form
        // insists on a choice, it cannot be answered with text alone.
        if (other !== undefined && a.text !== undefined && !required?.includes(key)) {
          return { [other]: a.text };
        }
        return null;
      },
    };
  }
  if (field.type === "string") {
    return {
      text,
      allowText: true,
      content: (a) => (a.text === undefined ? null : { [key]: a.text }),
    };
  }
  if (field.type === "number" || field.type === "integer") {
    return {
      text,
      allowText: true,
      content: (a) => {
        const n = Number(a.text);
        if (a.text === undefined || !Number.isFinite(n)) return null;
        return { [key]: field.type === "integer" ? Math.trunc(n) : n };
      },
    };
  }
  return null;
}

/** The response for an answer: accept with the content, or decline when it does not fit. */
export function answerElicitation(form: FormNeed, answer: NeedAnswer): CreateElicitationResponse {
  const content = form.content(answer);
  return content ? { action: "accept", content } : { action: "decline" };
}

/** The need of a form, as `needs.set` takes it. */
export function formNeed(id: string, form: FormNeed, expiresAt?: string): Omit<NeedsYou, "since"> {
  return {
    id,
    kind: "question",
    text: form.text,
    ...(form.options ? { options: form.options } : {}),
    allowText: form.allowText,
    answerable: "here",
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}
