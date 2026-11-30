/**
 * Redaction rules for transcript text. Each rule names the secret kind (the text that replaces a
 * match is `[redacted:<kind>]`) and cites where its format comes from.
 *
 * Every pattern is written to run in linear time: repetition is bounded, character classes that
 * follow each other are disjoint, and no group is repeated inside a repeated group. `redact.test.ts`
 * runs adversarial inputs against all of them.
 */

export const MARK = (kind: string): string => `[redacted:${kind}]`;

/**
 * A token rule replaces the whole match, or part of it when `replace` is given. `replace` gets the
 * capture groups and returns the new text, or null to keep the match (a false positive it can
 * tell apart).
 */
export interface Rule {
  kind: string;
  /** Where the format is documented. */
  source: string;
  pattern: RegExp;
  replace?: (groups: readonly (string | undefined)[]) => string | null;
}

/** Specific vendor token formats. They run first, so a generic rule never sees a half-redacted token. */
export const TOKEN_RULES: readonly Rule[] = [
  {
    kind: "aws-access-key",
    source:
      "gitleaks aws-access-token; AWS IAM unique ID prefixes (docs.aws.amazon.com/IAM/latest/UserGuide/reference_identifiers.html)",
    pattern: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA|AIDA|AROA)[A-Z2-7]{16}\b/g,
  },
  {
    kind: "github-token",
    source:
      "GitHub token formats (github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats); gitleaks github-pat, github-oauth, github-app-token, github-fine-grained-pat",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,251}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
  },
  {
    kind: "gitlab-token",
    source:
      "gitleaks gitlab-pat, gitlab-runner-registration-token; docs.gitlab.com/user/profile/personal_access_tokens",
    pattern: /\b(?:glpat|glptt|glrt|gldt|glcbt|glsoat|glft|glimt|glagent)-[A-Za-z0-9_-]{20,64}\b/g,
  },
  {
    kind: "anthropic-key",
    source:
      "Anthropic API keys start with sk-ant- (docs.anthropic.com/en/api/getting-started); gitleaks anthropic-api-key, anthropic-admin-api-key",
    pattern: /\bsk-ant-[a-z]{2,10}\d{0,3}-[A-Za-z0-9_-]{20,300}/g,
  },
  {
    kind: "openai-key",
    source:
      "OpenAI keys sk-, sk-proj-, sk-svcacct-, sk-admin- (platform.openai.com/docs/api-reference/authentication); gitleaks openai-api-key, which matches the T3BlbkFJ marker",
    pattern:
      /\b(?:sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,300}|sk-[A-Za-z0-9_-]{0,40}T3BlbkFJ[A-Za-z0-9_-]{0,40}|sk-[A-Za-z0-9]{40,64})(?![A-Za-z0-9_-])/g,
  },
  {
    kind: "google-key",
    source:
      "gitleaks gcp-api-key (AIza), GCP OAuth client secret (GOCSPX-), Google OAuth 2.0 access tokens (ya29.) (developers.google.com/identity/protocols/oauth2)",
    pattern:
      /\b(?:AIza[A-Za-z0-9_-]{35}|GOCSPX-[A-Za-z0-9_-]{28}|ya29\.[A-Za-z0-9_-]{30,400})(?![A-Za-z0-9_-])/g,
  },
  {
    kind: "xai-key",
    source:
      "xAI API keys start with xai- (docs.x.ai/developers/rest-api-reference/management/auth; reference/docs/grok)",
    pattern: /\bxai-[A-Za-z0-9]{20,200}(?![A-Za-z0-9])/g,
  },
  {
    kind: "stripe-key",
    source:
      "Stripe secret and restricted keys, webhook secrets (docs.stripe.com/keys, docs.stripe.com/webhooks); gitleaks stripe-access-token",
    pattern: /\b(?:[sr]k_(?:test|live|prod)_[A-Za-z0-9]{10,99}|whsec_[A-Za-z0-9]{24,99})\b/g,
  },
  {
    kind: "npm-token",
    source:
      "npm granular access tokens, npm_ plus 36 characters (github.blog/changelog/2021-09-23-npm-new-access-token-prefix); gitleaks npm-access-token",
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/g,
  },
  {
    kind: "pypi-token",
    source:
      "PyPI API tokens, pypi-AgE prefix (pypi.org/help/#apitoken); gitleaks pypi-upload-token",
    pattern: /\bpypi-AgE[A-Za-z0-9_-]{50,300}/g,
  },
  {
    kind: "slack-token",
    source:
      "Slack token prefixes xox[abposr]- and xapp- (api.slack.com/authentication/token-types); gitleaks slack-bot-token, slack-user-token, slack-app-token, slack-webhook-url",
    pattern:
      /\b(?:xox[abposr]-[A-Za-z0-9-]{10,200}|xapp-\d-[A-Za-z0-9]{6,20}-\d{8,16}-[A-Za-z0-9]{20,100}|https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{20,120})/g,
  },
  {
    kind: "sendgrid-key",
    source: "SendGrid API keys, SG. plus 22 and 43 characters (gitleaks sendgrid-api-token)",
    pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g,
  },
  {
    kind: "huggingface-token",
    source:
      "Hugging Face user access tokens, hf_ prefix (huggingface.co/docs/hub/security-tokens); gitleaks huggingface-access-token",
    pattern: /\bhf_[A-Za-z]{34}\b/g,
  },
  {
    kind: "jwt",
    source:
      "RFC 7519 JSON Web Token: base64url header and payload both start with eyJ, the encoding of '{\"'; gitleaks jwt",
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
];

/** Where a credential travels in a request. */
export const HEADER_RULES: readonly Rule[] = [
  {
    kind: "bearer-token",
    source: "RFC 6750 section 2.1 (Bearer scheme in the Authorization header)",
    pattern: /\b(Bearer\s{1,20})[A-Za-z0-9._~+/-]{16,2048}=*/gi,
    replace: (g) => `${g[0] ?? ""}${MARK("bearer-token")}`,
  },
  {
    kind: "basic-auth",
    source: "RFC 7617 (Basic scheme in the Authorization header)",
    pattern: /\b(Authorization\s{0,20}[:=]\s{0,20}["']?Basic\s{1,20})[A-Za-z0-9+/]{8,2048}={0,2}/gi,
    replace: (g) => `${g[0] ?? ""}${MARK("basic-auth")}`,
  },
  {
    kind: "url-credentials",
    source: "RFC 3986 section 3.2.1 (userinfo in a URI)",
    pattern: /\b([A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/)[^\s:/@"'<>]{1,100}:[^\s/@"'<>]{1,200}@/g,
    replace: (g) => `${g[0] ?? ""}${MARK("url-credentials")}@`,
  },
];

/**
 * Words that mark a variable, key or flag as holding a secret. `PWD` and a bare `KEY` or `AUTH`
 * are left out on purpose: `PWD` is the working directory, `AUTHOR` and `sort_key` are not secrets.
 */
const SECRET_WORD =
  "(?:SECRET|TOKEN(?!S)|PASSWORD|PASSWD|PASSPHRASE|API[_-]?KEY|APIKEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIALS?)";

/** Words that make the bare, unlabelled string next to them worth a look. */
const KEYWORD =
  "(?:secret|token|password|passwd|passphrase|api[_ -]?key|credential|private[_ -]?key|bearer|authorization)";

/** A value that is code, a placeholder or a reference, not a literal secret. */
const NOT_LITERAL =
  /^(?:\$|<|\{\{|%|\[redacted:|process\.env|os\.environ|env\.|getenv|null$|none$|undefined$|true$|false$|string$|your[_-]|example|changeme$|xxx|\*{3}|\.{3})/i;

export const ASSIGNMENT_RULES: readonly Rule[] = [
  {
    kind: "secret-assignment",
    source:
      "KEY=value and key: value forms of .env files and JSON, for names such as SECRET, TOKEN, PASSWORD, API_KEY (12factor.net/config; gitleaks generic-api-key)",
    // key, closing quote of the key and separator, then a quoted value or a bare one.
    pattern: new RegExp(
      `(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]{0,40}${SECRET_WORD}(?:_?(?:KEY|VALUE))?)(["']?\\s{0,20}[=:]\\s{0,20})(?:(["'\`])((?:(?!\\3)[^\\n\\\\]|\\\\.){4,300})\\3|([^\\s"'\`,;\\[\\](){}<>$]{6,300}))`,
      "gi",
    ),
    replace: (g) => {
      const [key, sep, quote, quoted, bare] = g;
      const value = quoted ?? bare ?? "";
      if (NOT_LITERAL.test(value)) return null;
      // `token: string` and `password=password`: a bare lowercase word is code, not a secret.
      if (quoted === undefined && /^[a-z]{1,15}$/.test(value)) return null;
      const q = quote ?? "";
      return `${key}${sep}${q}${MARK("secret-assignment")}${q}`;
    },
  },
  {
    kind: "cli-secret",
    source: "Command-line flags such as --password, --token, --api-key followed by a value",
    pattern:
      /(--(?:[A-Za-z0-9]+-){0,3}(?:password|passwd|token|secret|api-key|apikey|access-key|private-key)(?:-[A-Za-z0-9]+){0,2})(\s{1,20})(?!-)([^\s"'`[\](){}<>$]{6,300})/gi,
    replace: (g) => {
      const [flag, space, value] = g;
      if (NOT_LITERAL.test(value ?? "")) return null;
      return `${flag}${space}${MARK("cli-secret")}`;
    },
  },
];

const entropy = (s: string): number => {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
};

const HASH_LENGTHS = new Set([32, 40, 56, 64, 96, 128]);

/**
 * Last resort: a long base64 or hex string a few characters after a word such as `token` or
 * `password`. It must look random (high entropy, digits and letters mixed). A hex string of a
 * common hash length (a git SHA, an MD5, a SHA-256) is kept unless the keyword is right beside it.
 */
export const ENTROPY_RULE: Rule = {
  kind: "high-entropy",
  source:
    "Shannon entropy check used by gitleaks (entropy) and trufflehog, applied only near a secret-like keyword to stay conservative",
  pattern: new RegExp(
    `(${KEYWORD})([^\\n]{0,30}?)(?<![A-Za-z0-9+/_=-])([A-Za-z0-9+/_=-]{32,512})(?![A-Za-z0-9+/_=-])`,
    "gi",
  ),
  replace: (g) => {
    const [word, gap, candidate] = g;
    if (candidate === undefined) return null;
    const hex = /^[0-9a-fA-F]+$/.test(candidate);
    const tight = (gap ?? "").length <= 4;
    if (hex && HASH_LENGTHS.has(candidate.length) && !tight) return null;
    if (!/\d/.test(candidate) || !/[A-Za-z]/.test(candidate)) return null;
    // Words joined by `_` or `-` are identifiers, not keys.
    if (/^[A-Za-z]+(?:[_-][A-Za-z]+)+$/.test(candidate)) return null;
    if (entropy(candidate) < (hex ? 3.0 : 3.8)) return null;
    return `${word}${gap}${MARK("high-entropy")}`;
  },
};

const BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const FOOTER = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const BASE64_START = /[A-Za-z0-9+/=]/;
const BASE64_LINE = /^[A-Za-z0-9+/=]{1,100}\r?$/;
export const PRIVATE_KEY_SOURCE =
  "RFC 7468 PEM labels ending in PRIVATE KEY; OpenSSH and PGP blocks; gitleaks private-key";
/** Longest key block (BEGIN line to END line) that is redacted whole. A 4096-bit RSA key is about 3.2 KB. */
const MAX_KEY_BLOCK = 16_384;

/** Where a block with no footer in reach ends: the base64 lines that follow its header. */
function bodyEnd(text: string, from: number): number {
  const limit = Math.min(text.length, from + MAX_KEY_BLOCK);
  let pos = from;
  if (text[pos] === "\r") pos++;
  if (text[pos] === "\n") pos++;
  for (;;) {
    // Not a base64 line: nothing to take. Checked first, so a flood of header lines costs nothing.
    if (!BASE64_START.test(text[pos] ?? "")) return pos;
    // Look for the end of the line inside the window only, never to the end of the text.
    const window = text.slice(pos, limit);
    const nl = window.indexOf("\n");
    const eol = nl === -1 ? limit : pos + nl;
    if (eol <= pos || !BASE64_LINE.test(text.slice(pos, eol))) return pos;
    pos = eol < text.length ? eol + 1 : eol;
    if (pos >= limit) return pos;
  }
}

/**
 * PEM private key blocks, including a block whose end was cut off. Footers are collected in one
 * pass and the cursor only moves forward, so many unmatched BEGIN lines cannot make it quadratic.
 */
export function redactPrivateKeys(text: string): { text: string; count: number } {
  if (!text.includes("-----BEGIN ")) return { text, count: 0 };
  const footers: { at: number; end: number }[] = [];
  FOOTER.lastIndex = 0;
  for (let f = FOOTER.exec(text); f !== null; f = FOOTER.exec(text)) {
    footers.push({ at: f.index, end: f.index + f[0].length });
  }
  let out = "";
  let last = 0;
  let count = 0;
  let fi = 0;
  BEGIN.lastIndex = 0;
  for (let m = BEGIN.exec(text); m !== null; m = BEGIN.exec(text)) {
    const bodyStart = m.index + m[0].length;
    while (fi < footers.length && (footers[fi] as { at: number }).at < bodyStart) fi++;
    const footer = footers[fi];
    const stop =
      footer && footer.at - bodyStart <= MAX_KEY_BLOCK ? footer.end : bodyEnd(text, bodyStart);
    out += text.slice(last, m.index) + MARK("private-key");
    last = stop;
    count++;
    BEGIN.lastIndex = stop;
  }
  return { text: out + text.slice(last), count };
}
