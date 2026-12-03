import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CLI_KINDS, type CliKind } from "@conveno/protocol";

/**
 * Model and effort for background workers. Conveno keeps no model list of its own: names are the
 * CLI's own ids (`sonnet`, `grok-4.6`, `provider/model`), passed through as given.
 *
 * Priority for a worker: what the spawner asked for, then the user's default for that CLI
 * (`workerModels` in the settings), then the CLI's own default (nothing is set).
 */
export interface WorkerModelChoice {
  model?: string;
  effort?: string;
}

/** One value a CLI offers for its model or effort option. */
export interface MenuItem {
  value: string;
  name: string;
}

/** The models and effort levels a CLI offered the last time a worker of it started. */
export interface ModelMenu {
  models: MenuItem[];
  efforts: MenuItem[];
  /** What the CLI was set to after Conveno applied the worker's choice. */
  current: WorkerModelChoice;
  /** ISO time it was read. */
  at: string;
}

export type ModelMenus = Partial<Record<CliKind, ModelMenu>>;

const MAX_NAME = 200;

const CONTROL = /\p{Cc}/u;

/**
 * A model or effort name as given by a person or an agent: trimmed, non-empty, bounded, with no
 * control characters (it ends up on a command line and in a terminal).
 */
export function cleanModelName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s.length > 0 && s.length <= MAX_NAME && !CONTROL.test(s) ? s : undefined;
}

/**
 * One item of a menu a CLI offered: a value with a control character is dropped, a name has them
 * taken out (and falls back to the value when nothing is left).
 */
function menuItem(value: unknown, name: unknown): MenuItem | undefined {
  if (typeof value !== "string" || value === "" || CONTROL.test(value)) return undefined;
  const shown = typeof name === "string" ? name.replace(/\p{Cc}+/gu, " ").trim() : "";
  return { value, name: shown === "" ? value : shown };
}

/** Parse the `workerModels` settings value; anything malformed is dropped. */
export function parseWorkerModels(v: unknown): Partial<Record<CliKind, WorkerModelChoice>> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Partial<Record<CliKind, WorkerModelChoice>> = {};
  for (const cli of CLI_KINDS) {
    const c = (v as Record<string, unknown>)[cli];
    if (typeof c !== "object" || c === null) continue;
    const model = cleanModelName((c as Record<string, unknown>).model);
    const effort = cleanModelName((c as Record<string, unknown>).effort);
    if (model || effort) out[cli] = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  }
  return out;
}

/** The worker's model and effort: each field from the request, else the user's default. */
export function resolveWorkerModel(
  requested: WorkerModelChoice | undefined,
  defaults: WorkerModelChoice | undefined,
): WorkerModelChoice {
  const model = cleanModelName(requested?.model) ?? cleanModelName(defaults?.model);
  const effort = cleanModelName(requested?.effort) ?? cleanModelName(defaults?.effort);
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

interface RawOption {
  id?: unknown;
  category?: unknown;
  currentValue?: unknown;
  options?: unknown;
}

const MODEL_IDS = ["model"];
const EFFORT_IDS = ["effort", "reasoning_effort", "thought_level"];

/** The ACP session config option for `kind`: by category, else by a known id. */
export function findModelOption(
  options: unknown,
  kind: "model" | "effort",
): { id: string; current?: string; values: MenuItem[] } | undefined {
  if (!Array.isArray(options)) return undefined;
  const list = options as RawOption[];
  const category = kind === "model" ? "model" : "thought_level";
  const ids = kind === "model" ? MODEL_IDS : EFFORT_IDS;
  const o =
    list.find((x) => x?.category === category) ??
    list.find((x) => typeof x?.id === "string" && ids.includes(x.id));
  if (!o || typeof o.id !== "string") return undefined;
  const flat = (Array.isArray(o.options) ? o.options : []).flatMap((x: unknown) => {
    const item = x as { options?: unknown };
    return Array.isArray(item?.options) ? (item.options as unknown[]) : [x];
  });
  const values: MenuItem[] = [];
  for (const x of flat as { value?: unknown; name?: unknown }[]) {
    const item = menuItem(x?.value, x?.name);
    if (item) values.push(item);
  }
  return {
    id: o.id,
    ...(typeof o.currentValue === "string" && !CONTROL.test(o.currentValue)
      ? { current: o.currentValue }
      : {}),
    values,
  };
}

/** The menu a CLI offers, from its ACP session config options. */
export function menuFromConfigOptions(options: unknown, at: string): ModelMenu {
  const m = findModelOption(options, "model");
  const e = findModelOption(options, "effort");
  return {
    models: m?.values ?? [],
    efforts: e?.values ?? [],
    current: {
      ...(m?.current ? { model: m.current } : {}),
      ...(e?.current ? { effort: e.current } : {}),
    },
    at,
  };
}

/** Short label for a card: `sonnet · high`, or undefined when nothing is known. */
export function modelLabel(c: WorkerModelChoice | undefined): string | undefined {
  const parts = [c?.model, c?.effort].filter((x): x is string => !!x);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function parseItems(v: unknown): MenuItem[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x: unknown) => {
    if (typeof x !== "object" || x === null) return [];
    const item = menuItem((x as MenuItem).value, (x as MenuItem).name);
    return item ? [item] : [];
  });
}

/** Read the remembered menus (`dataPaths(...).workerModels`). Missing or malformed: none. */
export function readModelMenus(path: string): ModelMenus {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof v !== "object" || v === null) return {};
    const out: ModelMenus = {};
    for (const cli of CLI_KINDS) {
      const m = (v as Record<string, unknown>)[cli] as Record<string, unknown> | undefined;
      if (typeof m !== "object" || m === null) continue;
      const cur = (m.current ?? {}) as Record<string, unknown>;
      const model = cleanModelName(cur.model);
      const effort = cleanModelName(cur.effort);
      out[cli] = {
        models: parseItems(m.models),
        efforts: parseItems(m.efforts),
        current: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
        at: typeof m.at === "string" ? m.at : "",
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember the menu of one CLI. Written atomically; failures are ignored (it is a cache). */
export function writeModelMenu(path: string, cli: CliKind, menu: ModelMenu): void {
  try {
    const all = { ...readModelMenus(path), [cli]: menu };
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch {
    // A cache: the next worker start writes it again.
  }
}
