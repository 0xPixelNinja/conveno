import { parse, patch } from "@decimalturn/toml-patch";

type Table = Record<string, unknown>;

export const SERVER_NAME = "conveno";
/** The pattern of the allow rule: every tool of our server, in Grok's `server__tool` spelling. */
export const RULE_PATTERN = `${SERVER_NAME}__*`;

class ConfigParseError extends Error {}

export function parseToml(path: string, text: string): Table {
  try {
    return parse(text) as Table;
  } catch (err) {
    throw new ConfigParseError(
      `Cannot parse ${path} as TOML (${err instanceof Error ? err.message : String(err)}). Fix or move the file, then run conveno again. Conveno did not change it.`,
    );
  }
}

export interface ServerSpec {
  command: string;
  args: string[];
  /** Variables Grok passes to the server, which it starts with almost none of its own. */
  env?: Record<string, string>;
}

const isTable = (v: unknown): v is Table =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function serverOf(doc: Table): Table | undefined {
  const ours = isTable(doc.mcp_servers) ? doc.mcp_servers[SERVER_NAME] : undefined;
  return isTable(ours) ? ours : undefined;
}

/** The entries of an env table, sorted, for comparing. */
const envKey = (env: unknown): string =>
  isTable(env) ? JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))) : "[]";

export const matchesSpec = (server: Table | undefined, spec: ServerSpec): boolean =>
  server !== undefined &&
  server.command === spec.command &&
  JSON.stringify(server.args) === JSON.stringify(spec.args) &&
  envKey(server.env) === envKey(spec.env ?? {});

/** True for the MCP allow rule Conveno writes. Extra keys on the rule make it someone else's. */
const isMcpRule = (r: unknown): boolean =>
  isTable(r) &&
  r.action === "allow" &&
  r.tool === "mcp" &&
  r.pattern === RULE_PATTERN &&
  Object.keys(r).length === 3;

/** Tail of the watch rule Conveno writes. Grok splits chains and refuses `$(...)` before it matches. */
export const WATCH_TAIL = " watch *";

/** Tail of the narrower rule an earlier build wrote; it never matched a quoted Windows command. */
export const NARROW_TAIL = " watch [a-z0-9]*";

/** The last word of a conveno command: the `conveno` launcher or a script such as `.../bin.js`. */
const CONVENO_WORD = /(?:^|[/\\ ])(?:conveno(?:\.cmd|\.ps1|\.exe)?|bin\.[cm]?js)$/;

/**
 * True for an allow rule that lets Conveno's `watch` command run without a prompt: a bash rule
 * whose pattern is `<conveno command> watch *` (or, with `pattern`, any exact string, such as the
 * narrower `... watch [a-z0-9]*` of an earlier build). Without `pattern`, any conveno path, which
 * only install uses to replace a stale rule after a move: the word before `watch` must be a conveno
 * launcher or script, so a user's own `/x/conveno-tools watch *` is never taken for ours.
 * Uninstall always passes exact patterns (`isOurRule`).
 */
const isWatchRule = (r: unknown, pattern?: string): boolean => {
  if (
    !(isTable(r) && r.action === "allow" && r.tool === "bash") ||
    typeof r.pattern !== "string" ||
    Object.keys(r).length !== 3
  ) {
    return false;
  }
  if (pattern !== undefined) return r.pattern === pattern;
  if (r.pattern.endsWith(NARROW_TAIL)) return true;
  return (
    r.pattern.endsWith(WATCH_TAIL) &&
    CONVENO_WORD.test(r.pattern.slice(0, -WATCH_TAIL.length).replace(/"/g, ""))
  );
};

/** Either of the allow rules Conveno wrote, the watch one only if its pattern is one of `watchPatterns`. */
const isOurRule = (r: unknown, watchPatterns: string[]): boolean =>
  isMcpRule(r) || watchPatterns.some((p) => isWatchRule(r, p));

function rulesOf(doc: Table): unknown[] | undefined {
  const rules = isTable(doc.permission) ? doc.permission.rules : undefined;
  return Array.isArray(rules) ? rules : undefined;
}

/** True when the MCP rule and the exact watch rule are both there. */
export const hasRules = (doc: Table, watchPattern: string): boolean => {
  const rules = rulesOf(doc) ?? [];
  return rules.some(isMcpRule) && rules.some((r) => isWatchRule(r, watchPattern));
};

/** True when any rule of ours is there (the watch rule only with one of `watchPatterns`). */
export const hasAnyRule = (doc: Table, watchPatterns: string[]): boolean =>
  rulesOf(doc)?.some((r) => isOurRule(r, watchPatterns)) ?? false;

const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

/** TOML basic strings use the same escapes as JSON for everything we write. */
const q = (s: string): string => JSON.stringify(s);

function serverText(spec: ServerSpec, eol: string): string {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${q(spec.command)}`,
    `args = [${spec.args.map(q).join(", ")}]`,
    ...(spec.env && Object.keys(spec.env).length > 0
      ? [
          `env = { ${Object.entries(spec.env)
            .map(([k, v]) => `${k} = ${q(v)}`)
            .join(", ")} }`,
        ]
      : []),
    "",
  ].join(eol);
}

function ruleText(eol: string, tool: "mcp" | "bash", pattern: string): string {
  return [
    "[[permission.rules]]",
    'action = "allow"',
    `tool = ${q(tool)}`,
    `pattern = ${q(pattern)}`,
    "",
  ].join(eol);
}

const EMPTYABLE = new Set(["mcp_servers", "permission", "rules"]);

/** A copy of `v` in which an emptied `mcp_servers`, `permission` or `rules` is gone, children first. */
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(prune);
  if (!isTable(v)) return v;
  const out: Table = {};
  for (const [k, child] of Object.entries(v)) {
    const p = prune(child);
    const empty =
      (Array.isArray(p) && p.length === 0) || (isTable(p) && Object.keys(p).length === 0);
    if (!(empty && EMPTYABLE.has(k))) out[k] = p;
  }
  return out;
}

/** Compare parsed data, treating an emptied `mcp_servers`, `permission` or `rules` as missing. */
const sameData = (a: Table, b: Table): boolean =>
  JSON.stringify(prune(a)) === JSON.stringify(prune(b));

/** `text` with a header line as the start of each section. The first one has no header. */
function sections(text: string): { key: string | null; text: string }[] {
  const out: { key: string | null; text: string }[] = [{ key: null, text: "" }];
  for (const line of text.split(/(?<=\n)/)) {
    const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line.replace(/\r?\n$/, ""));
    if (m) out.push({ key: (m[1] as string).replace(/["'\s]/g, ""), text: line });
    else (out.at(-1) as { text: string }).text += line;
  }
  return out;
}

/**
 * Drop the sections whose header is `key` (or a subtable of it) and for which `drop` returns true.
 * The blank line that separated a dropped last section from the rest goes with it.
 */
function dropSections(text: string, keys: string[], drop: (section: string) => boolean): string {
  const all = sections(text);
  let lastDropped = false;
  const kept = all.filter((s, i) => {
    const hit =
      s.key !== null && keys.some((k) => s.key === k || s.key?.startsWith(`${k}.`)) && drop(s.text);
    if (i === all.length - 1) lastDropped = hit;
    return !hit;
  });
  let out = kept.map((s) => s.text).join("");
  if (lastDropped) out = out.replace(/(\r?\n)+$/, "") + (out.trim() === "" ? "" : eolOf(text));
  return out;
}

const parsesTo = (text: string, expected: Table): boolean => {
  try {
    return sameData(parse(text) as Table, expected);
  } catch {
    return false;
  }
};

/** Drop the `[[permission.rules]]` sections that hold one of our watch rules, other than `keep`. */
function dropStaleWatchRules(text: string, keep: string): string {
  return dropSections(text, ["permission.rules"], (section) => {
    try {
      const rule = (parse(section) as { permission?: { rules?: unknown[] } }).permission?.rules;
      return rule?.length === 1 && isWatchRule(rule[0]) && !isWatchRule(rule[0], keep);
    } catch {
      return false;
    }
  });
}

/**
 * Add our server table and our two allow rules (the MCP tools, and the `watch` command at
 * `watchPattern`) where they are missing, by appending text to the file. A watch rule for another
 * conveno path is replaced. If the result does not parse to the expected data (for example the user
 * already defines the rules as an inline `rules = [...]`), fall back to a comment-preserving patch.
 */
export function addConfig(
  path: string,
  before: string,
  spec: ServerSpec,
  watchPattern: string,
): string {
  const doc = parseToml(path, before);
  const expected = structuredClone(doc);
  const servers = isTable(expected.mcp_servers) ? expected.mcp_servers : {};
  servers[SERVER_NAME] = {
    command: spec.command,
    args: spec.args,
    ...(spec.env && Object.keys(spec.env).length > 0 ? { env: spec.env } : {}),
  };
  expected.mcp_servers = servers;
  const permission = isTable(expected.permission) ? expected.permission : {};
  const rules = (Array.isArray(permission.rules) ? permission.rules : []).filter(
    (r) => !isWatchRule(r) || isWatchRule(r, watchPattern),
  );
  if (!rules.some(isMcpRule)) {
    rules.push({ action: "allow", tool: "mcp", pattern: RULE_PATTERN });
  }
  if (!rules.some((r) => isWatchRule(r, watchPattern))) {
    rules.push({ action: "allow", tool: "bash", pattern: watchPattern });
  }
  permission.rules = rules;
  expected.permission = permission;

  const eol = eolOf(before);
  const needServer = !matchesSpec(serverOf(doc), spec);
  let text = needServer && serverOf(doc) ? removeServerText(before) : before;
  text = dropStaleWatchRules(text, watchPattern);
  const rulesBefore = rulesOf(doc) ?? [];
  const append = (block: string) => {
    const sep = text === "" ? "" : text.endsWith("\n") ? eol : eol + eol;
    text = text + sep + block;
  };
  if (needServer) append(serverText(spec, eol));
  if (!rulesBefore.some(isMcpRule)) append(ruleText(eol, "mcp", RULE_PATTERN));
  if (!rulesBefore.some((r) => isWatchRule(r, watchPattern)))
    append(ruleText(eol, "bash", watchPattern));
  if (parsesTo(text, expected)) return text;
  return patch(before, expected as never);
}

function removeServerText(text: string): string {
  return dropSections(text, [`mcp_servers.${SERVER_NAME}`], () => true);
}

/** Remove our server table (and its subtables) and the allow rules Conveno wrote, matched exactly. Everything else stays byte for byte. */
export function removeConfig(path: string, before: string, watchPatterns: string[]): string {
  const doc = parseToml(path, before);
  const expected = structuredClone(doc);
  if (isTable(expected.mcp_servers)) delete expected.mcp_servers[SERVER_NAME];
  const rules = rulesOf(expected);
  if (rules && isTable(expected.permission)) {
    expected.permission.rules = rules.filter((r) => !isOurRule(r, watchPatterns));
  }

  const text = dropSections(removeServerText(before), ["permission.rules"], (section) => {
    try {
      const rule = (parse(section) as { permission?: { rules?: unknown[] } }).permission?.rules;
      return rule?.length === 1 && isOurRule(rule[0], watchPatterns);
    } catch {
      return false;
    }
  });
  if (parsesTo(text, expected)) return text;
  return patch(before, expected as never);
}
