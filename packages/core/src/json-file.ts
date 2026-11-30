import { readFile } from "node:fs/promises";
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  type Node,
  type ParseError,
  parse,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";

export type JsonObject = Record<string, unknown>;

export interface LoadedJson {
  /** Raw file text, or null when the file does not exist. */
  raw: string | null;
  value: JsonObject;
  indent: string | number;
  trailingNewline: boolean;
}

export const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const PARSE_OPTIONS = { allowTrailingComma: true } as const;

/**
 * Read a JSON file that the CLI itself reads as JSONC (comments and trailing commas allowed).
 * Missing or blank files give `{}`; anything else that is not a JSON object throws.
 */
export async function loadJson(path: string): Promise<LoadedJson> {
  let raw: string | null;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") raw = null;
    else throw new Error(`Cannot read ${path}: ${(err as Error).message}. Check its permissions.`);
  }
  if (raw === null || raw.trim() === "") {
    return { raw, value: {}, indent: 2, trailingNewline: true };
  }
  const errors: ParseError[] = [];
  const value: unknown = parse(
    raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw,
    errors,
    PARSE_OPTIONS,
  );
  const first = errors[0];
  if (first) {
    throw new Error(
      `${path} is not valid JSON (${printParseErrorCode(first.error)} at offset ${first.offset}). Fix or remove the file, then run the install again. Nothing was changed.`,
    );
  }
  if (!isObject(value)) {
    throw new Error(
      `${path} must contain a JSON object at the top level. Fix the file, then run the install again. Nothing was changed.`,
    );
  }
  return { raw, value, indent: detectIndent(raw), trailingNewline: raw.endsWith("\n") };
}

function detectIndent(raw: string): string | number {
  const m = /^([ \t]+)\S/m.exec(raw);
  if (!m?.[1]) return 2;
  return m[1].startsWith("\t") ? "\t" : m[1].length;
}

/**
 * One change: set `value` at `path`, or delete the key or array element when `value` is
 * undefined. With `insert`, the last path segment is an array index and `value` is appended to
 * that array.
 */
export interface JsonEdit {
  path: (string | number)[];
  value: unknown;
  insert?: boolean;
}

interface Style {
  unit: string;
  eol: string;
}

const lineIndent = (text: string, offset: number): string => {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start, offset))?.[0] ?? "";
};

/** `value` as JSON, its lines after the first indented by `indent`, in the file's own style. */
function render(value: unknown, multiline: boolean, indent: string, s: Style): string {
  if (!multiline) return JSON.stringify(value);
  return JSON.stringify(value, null, s.unit)
    .split("\n")
    .join(s.eol + indent);
}

/**
 * The text that joins the last two items of a list, so a new item is joined the same way; with one
 * item, the text between the opening bracket and it.
 */
function joiner(text: string, container: Node, items: Node[]): { sep: string; multiline: boolean } {
  const last = items[items.length - 1] as Node;
  const prev = items[items.length - 2];
  if (prev) {
    const sep = text.slice(prev.offset + prev.length, last.offset);
    // Comments between the items are not copied into the new join.
    return { sep: sep.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ""), multiline: sep.includes("\n") };
  }
  const open = text.slice(container.offset + 1, last.offset);
  return open.includes("\n")
    ? { sep: `,${open.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "")}`, multiline: true }
    : { sep: ", ", multiline: false };
}

/** Delete one item of a list (array element or object property) with its comma. */
function removeItem(text: string, container: Node, items: Node[], i: number): string {
  const item = items[i] as Node;
  const end = item.offset + item.length;
  if (items.length === 1) {
    // The inside of the brackets goes, so an array that had one item is `[]` again.
    return (
      text.slice(0, container.offset + 1) + text.slice(container.offset + container.length - 1)
    );
  }
  if (i === items.length - 1) {
    const prev = items[i - 1] as Node;
    return text.slice(0, prev.offset + prev.length) + text.slice(end);
  }
  const next = items[i + 1] as Node;
  return text.slice(0, item.offset) + text.slice(next.offset);
}

function appendItem(
  text: string,
  container: Node,
  items: Node[],
  itemText: (m: boolean, indent: string) => string,
): string {
  const last = items[items.length - 1] as Node;
  const { sep, multiline } = joiner(text, container, items);
  const indent = lineIndent(text, last.offset);
  const at = last.offset + last.length;
  return text.slice(0, at) + sep + itemText(multiline, indent) + text.slice(at);
}

/**
 * Put the first item into an empty `[]` or `{}` that sits inside another container, laid out like
 * the file around it: on its own lines when the container that holds it spans lines, inline when
 * that one is on a single line. Null when the container is not that simple (it holds whitespace or
 * a comment, or it is the top level), and the caller lets jsonc-parser format it.
 */
function fillEmpty(
  text: string,
  container: Node,
  s: Style,
  itemText: (multiline: boolean, indent: string) => string,
): string | null {
  const open = container.offset + 1;
  if (text.slice(open, container.offset + container.length - 1) !== "") return null;
  let outer = container.parent;
  if (outer?.type === "property") outer = outer.parent;
  if (!outer) return null;
  const multiline = text.slice(outer.offset, outer.offset + outer.length).includes("\n");
  const indent = lineIndent(text, container.offset);
  const body = multiline
    ? s.eol + indent + s.unit + itemText(true, indent + s.unit) + s.eol + indent
    : itemText(false, indent);
  return text.slice(0, open) + body + text.slice(open);
}

/** What `value` becomes when it sits under the keys of `rest`, the ones that do not exist yet. */
function nest(rest: (string | number)[], value: unknown): unknown {
  return rest.reduceRight<unknown>((acc, key) => ({ [String(key)]: acc }), value);
}

function applyOne(text: string, e: JsonEdit, s: Style, formattingOptions: object): string {
  const root = parseTree(text, [], PARSE_OPTIONS);
  const fallback = () =>
    applyEdits(
      text,
      modify(text, e.path, e.value, {
        formattingOptions,
        ...(e.insert ? { isArrayInsertion: true } : {}),
      }),
    );
  if (!root) return fallback();

  if (e.insert) {
    const arr = findNodeAtLocation(root, e.path.slice(0, -1));
    const items = arr?.type === "array" ? (arr.children ?? []) : [];
    if (arr && arr.type === "array" && items.length === 0) {
      return fillEmpty(text, arr, s, (m, ind) => render(e.value, m, ind, s)) ?? fallback();
    }
    if (!arr || items.length === 0) return fallback();
    return appendItem(text, arr, items, (m, ind) => render(e.value, m, ind, s));
  }

  const node = findNodeAtLocation(root, e.path);
  const parentPath = e.path.slice(0, -1);
  const key = e.path[e.path.length - 1];

  if (e.value === undefined) {
    if (!node || key === undefined) return text;
    const parent = findNodeAtLocation(root, parentPath);
    const items = parent?.children ?? [];
    if (!parent) return text;
    const i =
      parent.type === "array"
        ? items.indexOf(node)
        : items.findIndex((p) => p.children?.[1] === node);
    return i < 0 ? text : removeItem(text, parent, items, i);
  }

  if (node) {
    // Replace only the value; the key, its colon and everything around stay.
    const was = text.slice(node.offset, node.offset + node.length);
    const body = render(e.value, was.includes("\n"), lineIndent(text, node.offset), s);
    return text.slice(0, node.offset) + body + text.slice(node.offset + node.length);
  }

  // Add the key under the deepest object that already exists.
  for (let k = e.path.length - 1; k >= 0; k--) {
    const parent = findNodeAtLocation(root, e.path.slice(0, k));
    if (!parent) continue;
    const items = parent.children ?? [];
    if (parent.type !== "object") return fallback();
    const name = String(e.path[k]);
    const value = nest(e.path.slice(k + 1), e.value);
    if (items.length === 0) {
      // No sibling to copy the colon from: take the file's first one.
      const first = root.children?.[0];
      const [k0, v0] = [first?.children?.[0], first?.children?.[1]];
      const colon = k0 && v0 ? text.slice(k0.offset + k0.length, v0.offset) : ": ";
      const filled = fillEmpty(
        text,
        parent,
        s,
        (m, ind) => `${JSON.stringify(name)}${colon}${render(value, m, ind, s)}`,
      );
      return filled ?? fallback();
    }
    const lastProp = items[items.length - 1] as Node;
    const keyNode = lastProp.children?.[0];
    const valNode = lastProp.children?.[1];
    const colon =
      keyNode && valNode ? text.slice(keyNode.offset + keyNode.length, valNode.offset) : ": ";
    return appendItem(
      text,
      parent,
      items,
      (m, ind) => `${JSON.stringify(name)}${colon}${render(value, m, ind, s)}`,
    );
  }
  return fallback();
}

/**
 * Apply edits to the file's own text. Only the touched keys and array elements change: other
 * keys, duplicate keys, comments, escapes, key order, line endings and the way their neighbours
 * are laid out stay as they were, byte for byte. A new item is written in the style of the item
 * before it. When a container is empty, jsonc-parser formats it.
 */
export function editJson(file: LoadedJson, edits: JsonEdit[]): string {
  const bom = file.raw?.charCodeAt(0) === 0xfeff;
  let text = file.raw === null || file.raw.trim() === "" ? "{}\n" : file.raw;
  if (bom) text = text.slice(1);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const unit =
    file.indent === "\t" ? "\t" : " ".repeat(typeof file.indent === "number" ? file.indent : 2);
  const formattingOptions = {
    insertSpaces: file.indent !== "\t",
    tabSize: typeof file.indent === "number" ? file.indent : 2,
    eol,
  };
  for (const e of edits) text = applyOne(text, e, { unit, eol }, formattingOptions);
  return (bom ? "\uFEFF" : "") + text;
}

/** Structural equality that ignores object key order. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => sameJson(x, b[i]))
    );
  }
  if (isObject(a) && isObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && sameJson(a[k], b[k]));
  }
  return a === b;
}

/**
 * Edits that leave `entry` as the last item of the array under `path`, after dropping the items
 * `stale` matches. Items the user wrote are not touched, so they keep their layout.
 */
export function putInList(
  list: unknown,
  path: string[],
  entry: unknown,
  stale: (item: unknown) => boolean,
): JsonEdit[] {
  if (!Array.isArray(list)) return [{ path, value: [entry] }];
  const old = list.flatMap((x, i) => (stale(x) ? [i] : []));
  return [
    ...old.reverse().map((i) => ({ path: [...path, i], value: undefined })),
    { path: [...path, list.length - old.length], value: entry, insert: true },
  ];
}

export interface DropOptions {
  /**
   * The list was there before Conveno touched the file, so it stays, empty, when its last item
   * goes. Without it the key goes too: the list is taken to be Conveno's own.
   */
  keepEmpty?: boolean;
}

/**
 * Edits that drop the items `ours` matches from the array under `path`. When nothing else is in
 * the array, the key goes too, unless `keepEmpty` says the list existed before Conveno. Empty
 * when there is nothing to drop.
 */
export function dropFromList(
  list: unknown,
  path: string[],
  ours: (item: unknown) => boolean,
  opts: DropOptions = {},
): JsonEdit[] {
  if (!Array.isArray(list)) return [];
  const old = list.flatMap((x, i) => (ours(x) ? [i] : []));
  if (old.length === 0) return [];
  if (old.length === list.length && opts.keepEmpty !== true) return [{ path, value: undefined }];
  return old.reverse().map((i) => ({ path: [...path, i], value: undefined }));
}

/**
 * Did the file in `baseline` (its text before Conveno's install; null when it did not exist) have
 * a value at `path`, such as an empty `"stop": []`? False when there is no baseline (undefined),
 * so a caller without one treats what it finds as Conveno's own.
 */
export function existedBefore(
  baseline: string | null | undefined,
  path: (string | number)[],
): boolean {
  if (baseline === null || baseline === undefined) return false;
  const root = parseTree(
    baseline.charCodeAt(0) === 0xfeff ? baseline.slice(1) : baseline,
    [],
    PARSE_OPTIONS,
  );
  return root !== undefined && findNodeAtLocation(root, path) !== undefined;
}
