// The agent's questions (`elicitation/create`, form mode) as a need the person answers on
// Conveno's screen. Only forms Conveno can show whole are taken: one field. The rest are declined.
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

/** What to show for a form request, or null when Conveno cannot show it (the host declines). */
export function mapForm(p: CreateElicitationRequest): FormNeed | null {
  if (p.mode !== "form") return null;
  const props = (p as { requestedSchema?: { properties?: Record<string, Field> } }).requestedSchema
    ?.properties;
  const entries = Object.entries(props ?? {});
  const only = entries[0];
  if (entries.length !== 1 || !only) return null;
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
      ? (field.oneOf?.map((o) => ({ id: o.const, label: o.title || o.const })) ??
        field.enum?.map((v) => ({ id: v, label: v })))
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
      options: choices.map((c) => ({ ...c, label: clip(c.label, 200), effect: "other" as const })),
      allowText: false,
      content: (a) => {
        if (a.optionId === undefined) return null;
        return { [key]: field.type === "boolean" ? a.optionId === "true" : a.optionId };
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
export function formNeed(id: string, form: FormNeed, expiresAt: string): Omit<NeedsYou, "since"> {
  return {
    id,
    kind: "question",
    text: form.text,
    ...(form.options ? { options: form.options } : {}),
    allowText: form.allowText,
    answerable: "here",
    expiresAt,
  };
}
