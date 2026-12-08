/**
 * OpenCode permission requests and forms as Conveno "needs you" (PROTOCOL.md 5.10), and the
 * person's answer as the reply OpenCode takes. Pure.
 *
 * Shapes are from OpenCode 2.4.5 (`packages/schema/src/permission.ts`, `form.ts`), checked live:
 * `permission.asked` carries `{ id, sessionID, action, resources, save?, metadata?, source?,
 * message? }` and is answered with `ctx.permission.reply({ sessionID, requestID, decision })`,
 * `decision` one of `once`, `always`, `reject`. `form.created` carries `{ form: { id, sessionID,
 * title, metadata?, fields } }` and is answered with `ctx.session.form.reply({ sessionID, formID,
 * answer })`, `answer` an object of field key to value. The agent's `question` tool asks with a form
 * (`metadata.kind: "question"`).
 */

/** The person's answer from Conveno's screen (`NeedAnswer` in `@conveno/protocol`). */
export interface NeedAnswer {
  optionId?: string;
  text?: string;
}

/** One choice of a need (`NeedOption` in `@conveno/protocol`). */
export interface NeedOption {
  id: string;
  label: string;
  effect: "allow_once" | "allow_always" | "deny" | "other";
}

/** What the plugin sends with `needs.set` (the daemon fills in `since`). */
export interface NeedRequest {
  id: string;
  kind: "permission" | "question";
  text: string;
  options?: NeedOption[];
  allowText: boolean;
  tool?: string;
  answerable: "here" | "in-window";
}

/** The reply the plugin hands to OpenCode. */
export type OpenCodeReply =
  | { permission: { decision: "once" | "always" | "reject"; message?: string } }
  | { form: { answer: Record<string, string | number | boolean | string[]> } };

export interface MappedNeed {
  need: NeedRequest;
  /** The reply for the person's answer, or undefined when the answer does not fit. */
  reply(answer: NeedAnswer): OpenCodeReply | undefined;
}

const TEXT_MAX = 2_000;
const TOOL_MAX = 200;
const LABEL_MAX = 200;
const NEED_ID = /^[A-Za-z0-9_-]{1,64}$/;
// Like `opencode acp`: never collect a secret through another screen.
const SECRET = /password|passphrase|secret|token|api[_ -]?key|credential|private[_ -]?key/i;

const clip = (s: string, max: number): string =>
  s.length <= max ? s : `${s.slice(0, max - 3)}...`;
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v : undefined;
const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** A permission request as a need. Undefined when the request is not one. */
export function permissionNeed(request: unknown, canAnswer: boolean): MappedNeed | undefined {
  const r = obj(request);
  const id = str(r?.id);
  const action = str(r?.action);
  if (!r || !id || !NEED_ID.test(id) || !action) return undefined;
  const resources = Array.isArray(r.resources)
    ? r.resources.filter((x): x is string => typeof x === "string")
    : [];
  const text = str(r.message) ?? (resources.length > 0 ? resources.join("\n") : action);
  const savable = Array.isArray(r.save) && r.save.length > 0;
  const options: NeedOption[] = [
    { id: "once", label: "Allow once", effect: "allow_once" },
    ...(savable ? [{ id: "always", label: "Always allow", effect: "allow_always" as const }] : []),
    { id: "reject", label: "Deny", effect: "deny" },
  ];
  return {
    need: {
      id,
      kind: "permission",
      text: clip(text, TEXT_MAX),
      options,
      allowText: false,
      tool: clip(action, TOOL_MAX),
      answerable: canAnswer ? "here" : "in-window",
    },
    reply(answer) {
      const decision = answer.optionId;
      if (decision === "once" || decision === "reject" || (decision === "always" && savable)) {
        return { permission: { decision } };
      }
      return undefined;
    },
  };
}

interface Field {
  key: string;
  type: string;
  title?: string;
  description?: string;
  hidden?: boolean;
  default?: unknown;
  when?: unknown[];
  options?: Array<{ value: string; label?: string }>;
  custom?: boolean;
}

function fieldOf(v: unknown): Field | undefined {
  const f = obj(v);
  const key = str(f?.key);
  const type = str(f?.type);
  if (!f || !key || !type) return undefined;
  return f as unknown as Field;
}

/**
 * A form as a need. Conveno can answer one visible field of text, a choice (with or without a
 * typed answer) or yes/no; other fields may only be hidden ones with a default. Anything else, a
 * field that looks like a secret, or a server whose plugins cannot answer forms (before 2.4.5) is
 * shown as `in-window`.
 */
export function formNeed(form: unknown, canAnswer: boolean): MappedNeed | undefined {
  const f = obj(form);
  const id = str(f?.id);
  if (!f || !id || !NEED_ID.test(id) || !Array.isArray(f.fields)) return undefined;
  const fields = f.fields.map(fieldOf);
  if (fields.length === 0 || fields.some((x) => x === undefined)) return undefined;
  const all = fields as Field[];
  const visible = all.filter((x) => !x.hidden);
  const title = str(f.title);
  const [field] = visible;

  const describe = (x: Field | undefined): string => {
    const parts = [
      title && title !== "Questions" ? title : undefined,
      str(x?.title),
      str(x?.description),
    ].filter((p): p is string => p !== undefined);
    // A heading and the question after it stay apart: "Pick: Which one?".
    if (parts.length > 0) {
      return parts.reduce(
        (all, p) => (all === "" ? p : `${all}${/[.!?:]$/.test(all) ? " " : ": "}${p}`),
        "",
      );
    }
    return visible
      .map((v) => str(v.title) ?? v.key)
      .join("\n")
      .trim();
  };

  const inWindow = (): MappedNeed => ({
    need: {
      id,
      kind: "question",
      text: clip(
        describe(visible.length === 1 ? field : undefined) || "OpenCode has a question.",
        TEXT_MAX,
      ),
      allowText: false,
      answerable: "in-window",
    },
    reply: () => undefined,
  });

  const defaults: Record<string, string | number | boolean | string[]> = {};
  for (const x of all) {
    if (!x.hidden) continue;
    const d = x.default;
    if (typeof d === "string" || typeof d === "number" || typeof d === "boolean")
      defaults[x.key] = d;
    else return inWindow();
  }
  if (!canAnswer || visible.length !== 1 || !field) return inWindow();
  if (field.when && field.when.length > 0) return inWindow();
  if ([field.key, field.title, field.description].some((s) => s !== undefined && SECRET.test(s))) {
    return inWindow();
  }

  const text = clip(describe(field) || field.key, TEXT_MAX);
  const answerWith = (value: string | boolean) => ({
    form: { answer: { ...defaults, [field.key]: value } },
  });

  if (field.type === "boolean") {
    return {
      need: {
        id,
        kind: "question",
        text,
        options: [
          { id: "true", label: "Yes", effect: "other" },
          { id: "false", label: "No", effect: "other" },
        ],
        allowText: false,
        answerable: "here",
      },
      reply: (a) =>
        a.optionId === "true" || a.optionId === "false"
          ? answerWith(a.optionId === "true")
          : undefined,
    };
  }

  if (field.type === "string") {
    const choices = Array.isArray(field.options)
      ? field.options.filter((o) => typeof o?.value === "string" && o.value !== "")
      : [];
    if (choices.length > 12) return inWindow();
    const allowText = choices.length === 0 || field.custom === true;
    return {
      need: {
        id,
        kind: "question",
        text,
        ...(choices.length > 0
          ? {
              options: choices.map((o) => ({
                id: clip(o.value, 128),
                label: clip(str(o.label) ?? o.value, LABEL_MAX),
                effect: "other" as const,
              })),
            }
          : {}),
        allowText,
        answerable: "here",
      },
      reply(a) {
        if (a.text !== undefined && allowText) return answerWith(a.text);
        const pick = choices.find((o) => clip(o.value, 128) === a.optionId);
        return pick ? answerWith(pick.value) : undefined;
      },
    };
  }

  return inWindow();
}
