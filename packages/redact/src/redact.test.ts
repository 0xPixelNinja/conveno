import { describe, expect, it } from "vitest";
import { describeRules, redact, redactWithReport } from "./index.js";

/** Deterministic pseudo-random string, so fixtures are not literal token-looking text in the repo. */
function fake(len: number, alphabet: string, seed = 7): string {
  let x = seed;
  let out = "";
  for (let i = 0; i < len; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out += alphabet[(x >> 8) % alphabet.length];
  }
  return out;
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const B64URL = `${ALNUM}_-`;
const HEX = "0123456789abcdef";

describe("known token formats", () => {
  const cases: [string, string, string][] = [
    ["aws-access-key", `AKIA${fake(16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`, "AKIA"],
    ["github-token", `ghp_${fake(36, ALNUM)}`, "ghp_"],
    ["github-token", `gho_${fake(36, ALNUM, 2)}`, "gho_"],
    ["github-token", `ghs_${fake(40, ALNUM, 3)}`, "ghs_"],
    ["github-token", `github_pat_${fake(22, ALNUM)}_${fake(59, ALNUM, 4)}`, "github_pat_"],
    ["gitlab-token", `glpat-${fake(20, B64URL)}`, "glpat-"],
    ["anthropic-key", `sk-ant-api03-${fake(93, B64URL)}AA`, "sk-ant-"],
    ["anthropic-key", `sk-ant-oat01-${fake(60, B64URL, 5)}`, "sk-ant-"],
    ["openai-key", `sk-proj-${fake(64, B64URL)}`, "sk-proj-"],
    ["openai-key", `sk-${fake(20, ALNUM)}T3BlbkFJ${fake(20, ALNUM, 3)}`, "T3BlbkFJ"],
    ["openai-key", `sk-${fake(48, ALNUM, 9)}`, "sk-"],
    ["google-key", `AIza${fake(35, B64URL)}`, "AIza"],
    ["google-key", `GOCSPX-${fake(28, B64URL)}`, "GOCSPX"],
    ["google-key", `ya29.${fake(60, B64URL)}`, "ya29."],
    ["xai-key", `xai-${fake(80, ALNUM)}`, "xai-"],
    ["stripe-key", `sk_live_${fake(24, ALNUM)}`, "sk_live"],
    ["stripe-key", `rk_test_${fake(24, ALNUM, 3)}`, "rk_test"],
    ["stripe-key", `whsec_${fake(32, ALNUM)}`, "whsec_"],
    ["npm-token", `npm_${fake(36, ALNUM)}`, "npm_"],
    ["slack-token", `xoxb-${fake(12, "0123456789")}-${fake(24, ALNUM)}`, "xoxb-"],
    [
      "slack-token",
      `https://hooks.slack.com/services/T01ABCDEF/B01ABCDEF/${fake(24, ALNUM)}`,
      "hooks.slack.com",
    ],
    ["sendgrid-key", `SG.${fake(22, B64URL)}.${fake(43, B64URL, 3)}`, "SG."],
    [
      "huggingface-token",
      `hf_${fake(34, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")}`,
      "hf_",
    ],
    ["pypi-token", `pypi-AgEIcHlwaS5vcmc${fake(70, B64URL)}`, "pypi-"],
    ["jwt", `eyJ${fake(20, B64URL)}.eyJ${fake(40, B64URL, 2)}.${fake(43, B64URL, 3)}`, "eyJ"],
  ];
  for (const [kind, secret, needle] of cases) {
    it(`redacts ${kind} (${needle})`, () => {
      const out = redactWithReport(`before ${secret} after`);
      expect(out.text).toBe(`before [redacted:${kind}] after`);
      expect(out.findings[kind]).toBe(1);
    });
  }
});

describe("private keys", () => {
  const body = `${fake(64, ALNUM)}\n${fake(64, ALNUM, 2)}\n${fake(30, ALNUM, 3)}==`;
  it("redacts a whole PEM block", () => {
    for (const label of [
      "RSA PRIVATE KEY",
      "PRIVATE KEY",
      "OPENSSH PRIVATE KEY",
      "EC PRIVATE KEY",
      "ENCRYPTED PRIVATE KEY",
    ]) {
      const text = `a\n-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\nb`;
      expect(redact(text)).toBe("a\n[redacted:private-key]\nb");
    }
  });
  it("redacts a PGP private key block", () => {
    const text = `-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n${body}\n-----END PGP PRIVATE KEY BLOCK-----`;
    expect(redact(text)).toBe("[redacted:private-key]");
  });
  it("redacts a block whose end was cut off", () => {
    const text = `x\n-----BEGIN RSA PRIVATE KEY-----\n${body}\nthe user said hello`;
    const out = redact(text);
    expect(out).toBe("x\n[redacted:private-key]the user said hello");
  });
  it("leaves public keys and certificates alone", () => {
    const text = `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----\n-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
    expect(redact(text)).toBe(text);
  });
  it("redacts two blocks in one text", () => {
    const one = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
    expect(redact(`${one} and ${one}`)).toBe("[redacted:private-key] and [redacted:private-key]");
  });
});

describe("headers and URLs", () => {
  it("redacts a bearer token and keeps the scheme", () => {
    expect(redact(`Authorization: Bearer ${fake(40, ALNUM)}`)).toBe(
      "Authorization: Bearer [redacted:bearer-token]",
    );
    expect(
      redact(`curl -H "authorization: bearer ${fake(30, ALNUM)}.${fake(10, ALNUM)}"`),
    ).toContain("[redacted:bearer-token]");
  });
  it("keeps the word Bearer in prose", () => {
    const text = "The Bearer scheme is described in RFC 6750.";
    expect(redact(text)).toBe(text);
  });
  it("redacts Basic auth", () => {
    expect(redact(`Authorization: Basic ${btoa("deploy:hunter2hunter2")}`)).toBe(
      "Authorization: Basic [redacted:basic-auth]",
    );
  });
  it("redacts credentials in URLs and keeps the host", () => {
    expect(redact("clone https://alice:s3cr3tpass@example.com/org/repo.git")).toBe(
      "clone https://[redacted:url-credentials]@example.com/org/repo.git",
    );
    expect(redact("postgres://app:pw12345@db.internal:5432/main")).toBe(
      "postgres://[redacted:url-credentials]@db.internal:5432/main",
    );
  });
  it("keeps URLs without credentials", () => {
    const text = "see https://example.com:8080/path?x=1 and ssh://user@example.com/repo.git";
    expect(redact(text)).toBe(text);
  });
});

describe("secret-named assignments", () => {
  it("redacts .env lines", () => {
    expect(redact("DATABASE_PASSWORD=hunter2hunter2")).toBe(
      "DATABASE_PASSWORD=[redacted:secret-assignment]",
    );
    expect(redact("export SERVICE_TOKEN=abc123def456")).toBe(
      "export SERVICE_TOKEN=[redacted:secret-assignment]",
    );
    expect(redact("AWS_SECRET_ACCESS_KEY = wJalrXUtnFEMI/K7MDENG/bPxRfiCY")).toContain(
      "[redacted:secret-assignment]",
    );
    expect(redact("API_KEY: abcd1234efgh")).toBe("API_KEY: [redacted:secret-assignment]");
  });
  it("redacts quoted and JSON values", () => {
    expect(redact('{"password": "p@ss w0rd!"}')).toBe(
      '{"password": "[redacted:secret-assignment]"}',
    );
    expect(redact("password = 'abc1'")).toBe("password = '[redacted:secret-assignment]'");
    expect(redact('client_secret: "Zx9[stuff](1)"')).toBe(
      'client_secret: "[redacted:secret-assignment]"',
    );
  });
  it("redacts command line flags", () => {
    expect(redact("tool --password hunter2xyz run")).toBe(
      "tool --password [redacted:cli-secret] run",
    );
    expect(redact("tool --api-key=abcdef123456")).toBe(
      "tool --api-key=[redacted:secret-assignment]",
    );
  });
  it("keeps code that only mentions the names", () => {
    for (const text of [
      "const token: string = getToken();",
      "password = os.environ['DB_PASSWORD']",
      "TOKEN=$SERVICE_TOKEN",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax, not a template
      "API_KEY=${API_KEY}",
      "secret: <your secret here>",
      "max_tokens=100000",
      "token_count = 12345678",
      "AUTHOR=Jane Doe",
      "PWD=/home/user/project",
      "password=password",
      "const apiKey = process.env.API_KEY;",
      "the token is invalid",
      "set the password: then continue",
    ]) {
      expect(redact(text), text).toBe(text);
    }
  });
});

describe("high-entropy fallback", () => {
  it("redacts a random base64 string right after a keyword", () => {
    const secret = fake(44, `${ALNUM}+/`, 11);
    expect(redact(`here is the secret ${secret} ok`)).toBe(
      "here is the secret [redacted:high-entropy] ok",
    );
  });
  it("redacts a random hex string next to a keyword", () => {
    const secret = fake(48, HEX, 5);
    expect(redact(`my token for the staging env is ${secret}`)).toBe(
      "my token for the staging env is [redacted:high-entropy]",
    );
  });
  it("keeps long random strings with no keyword near", () => {
    const text = `value ${fake(44, `${ALNUM}+/`, 11)} end`;
    expect(redact(text)).toBe(text);
  });
  it("keeps a commit hash near the word token when not adjacent", () => {
    const sha = fake(40, HEX, 21);
    const text = `the token refresh landed in commit ${sha}`;
    expect(redact(text)).toBe(text);
  });
  it("keeps low-entropy and identifier-like strings", () => {
    const a = `password ${"a1".repeat(20)}`;
    expect(redact(a)).toBe(a);
    const b = "token some_really_long_identifier_name_for_the_thing";
    expect(redact(b)).toBe(b);
  });
});

describe("false positives that must survive", () => {
  const samples = [
    `commit ${fake(40, HEX, 1)}`,
    `sha256:${fake(64, HEX, 2)}`,
    `md5 ${fake(32, HEX, 3)}  file.bin`,
    `integrity sha512-${fake(86, `${ALNUM}+/`)}==`,
    "session 123e4567-e89b-42d3-a456-426614174000",
    "id 01ARZ3NDEKTSV4RRFFQ69G5FAV",
    '"resolved": "https://registry.npmjs.org/pkg/-/pkg-1.2.3.tgz"',
    "fix(daemon): accept tokens of any length",
    "/home/user/.config/some-app/settings.json",
    "https://example.com/org/repo/pull/123",
    `docker image ${fake(12, HEX)} built`,
    "Skipped sk-learn and sk-test notes",
  ];
  for (const text of samples) {
    it(`keeps: ${text.slice(0, 60)}`, () => {
      expect(redact(text)).toBe(text);
    });
  }
});

describe("behaviour", () => {
  it("is idempotent", () => {
    const text = `a ghp_${fake(36, ALNUM)} PASSWORD=hunter2hunter2 https://u:p4ssw0rd@h.example/x`;
    const once = redact(text);
    expect(redact(once)).toBe(once);
  });
  it("counts findings by kind", () => {
    const r = redactWithReport(
      `ghp_${fake(36, ALNUM)} ghp_${fake(36, ALNUM, 2)} TOKEN=abcdef123456`,
    );
    expect(r.findings).toEqual({ "github-token": 2, "secret-assignment": 1 });
  });
  it("returns text with nothing to redact unchanged", () => {
    expect(redact("plain text\nwith lines")).toBe("plain text\nwith lines");
    expect(redactWithReport("").findings).toEqual({});
  });
  it("cites a source for every rule", () => {
    for (const r of describeRules()) {
      expect(r.source.length, r.kind).toBeGreaterThan(10);
    }
  });
});

describe("adversarial input", () => {
  const MB = 1_000_000;
  const inputs: [string, string][] = [
    ["many BEGIN lines", "-----BEGIN PRIVATE KEY-----".repeat(40_000)],
    [
      "BEGIN then END of a certificate",
      "-----BEGIN PRIVATE KEY----- -----END CERTIFICATE-----".repeat(20_000),
    ],
    ["BEGIN with a short body each", "-----BEGIN PRIVATE KEY-----\nQUJDRA==\n".repeat(30_000)],
    ["one long key-like run", `-----BEGIN RSA PRIVATE KEY-----${"A".repeat(MB)}`],
    ["long identifier", "a".repeat(MB)],
    ["repeated keywords", "token".repeat(200_000)],
    ["keyword then long run", `token ${"a1B2".repeat(250_000)}`],
    ["repeated keyword and run", `password ${"x9Y8".repeat(200)} `.repeat(1200)],
    ["spaces after Bearer", `Bearer${" ".repeat(MB)}`],
    ["many Bearer", "Bearer ".repeat(100_000)],
    ["spaces after key", `TOKEN${" ".repeat(MB)}`],
    ["many assignment keys", "TOKEN=".repeat(150_000)],
    ["unterminated quote", `PASSWORD="${"a".repeat(MB)}`],
    ["many unterminated quotes", 'PASSWORD="abcd '.repeat(60_000)],
    ["url without end", `https://${"u".repeat(MB)}`],
    ["many schemes", "ab://".repeat(150_000)],
    ["many colons", `https://${"a:".repeat(300_000)}`],
    ["flag chain", `--${"a-".repeat(MB / 2)}`],
    ["many jwt headers", "eyJabcdefgh.".repeat(80_000)],
    ["sk prefix flood", "sk-".repeat(300_000)],
    ["xox flood", "xoxb-".repeat(200_000)],
  ];
  for (const [name, input] of inputs) {
    it(`finishes quickly: ${name}`, () => {
      const start = performance.now();
      redact(input);
      expect(performance.now() - start).toBeLessThan(4000);
    });
  }
});
