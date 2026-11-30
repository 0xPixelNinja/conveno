import {
  ASSIGNMENT_RULES,
  ENTROPY_RULE,
  HEADER_RULES,
  PRIVATE_KEY_SOURCE,
  type Rule,
  redactPrivateKeys,
  TOKEN_RULES,
} from "./rules.js";

export const PACKAGE_NAME = "@conveno/redact";

export interface RedactResult {
  text: string;
  /** Number of replacements, by secret kind. Empty when nothing matched. */
  findings: Record<string, number>;
}

/** Order matters: specific token formats first, then headers and URLs, then assignments, then the fallback. */
const PIPELINE: readonly Rule[] = [
  ...TOKEN_RULES,
  ...HEADER_RULES,
  ...ASSIGNMENT_RULES,
  ENTROPY_RULE,
];

function apply(text: string, rule: Rule, findings: Record<string, number>): string {
  return text.replace(rule.pattern, (match: string, ...args: unknown[]) => {
    // args: the capture groups, then the offset and the whole string. No rule uses named groups.
    const groups = args.slice(0, -2) as (string | undefined)[];
    const next = rule.replace ? rule.replace(groups) : `[redacted:${rule.kind}]`;
    if (next === null) return match;
    findings[rule.kind] = (findings[rule.kind] ?? 0) + 1;
    return next;
  });
}

/**
 * Replace secrets in transcript text with `[redacted:<kind>]` and report what was found. Pure,
 * synchronous and linear in the length of the text. Safe to run twice: a marker is never matched
 * again.
 *
 * Redaction is best effort. It catches known token formats, credentials in headers and URLs,
 * secret-named assignments and long random strings next to secret-like words. It cannot know a
 * password written in prose or a secret with no recognisable shape.
 */
export function redactWithReport(input: string): RedactResult {
  const findings: Record<string, number> = {};
  const keys = redactPrivateKeys(input);
  let text = keys.text;
  if (keys.count > 0) findings["private-key"] = keys.count;
  for (const rule of PIPELINE) text = apply(text, rule, findings);
  return { text, findings };
}

/** `redactWithReport(input).text`. */
export function redact(input: string): string {
  return redactWithReport(input).text;
}

/** Every rule with the source of its format, for docs and tests. */
export function describeRules(): { kind: string; source: string }[] {
  return [
    { kind: "private-key", source: PRIVATE_KEY_SOURCE },
    ...PIPELINE.map((r) => ({ kind: r.kind, source: r.source })),
  ];
}
