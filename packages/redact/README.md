# @conveno/redact

Removes secrets from a session's transcript text before another session reads it. The daemon runs
it on every `session.peek`; it cannot be turned off. Pure TypeScript, no dependencies, not published.

```ts
import { redact, redactWithReport } from "@conveno/redact";

redact("export GH=ghp_... and PASSWORD=hunter2hunter2");
// "export GH=[redacted:github-token] and PASSWORD=[redacted:secret-assignment]"

redactWithReport(text); // { text, findings: { "github-token": 1, ... } }
```

A match becomes `[redacted:<kind>]`. Running it twice gives the same text.

## What it finds

Specific formats run first, then headers and URLs, then assignments, then a fallback. Every rule
names its source in `describeRules()` and in `src/rules.ts`.

| Kind | Finds |
|---|---|
| `private-key` | PEM and OpenSSH/PGP private key blocks, also one cut off before its end line |
| `aws-access-key`, `github-token`, `gitlab-token`, `anthropic-key`, `openai-key`, `google-key`, `xai-key`, `stripe-key`, `npm-token`, `pypi-token`, `slack-token`, `sendgrid-key`, `huggingface-token` | Vendor token formats |
| `jwt` | Three-part JSON Web Tokens |
| `bearer-token`, `basic-auth` | Credentials in `Authorization` headers; the scheme word stays |
| `url-credentials` | `scheme://user:password@host`; scheme and host stay |
| `secret-assignment`, `cli-secret` | `NAME=value`, `name: "value"` and `--flag value` where the name holds SECRET, TOKEN, PASSWORD, PASSPHRASE, API_KEY, ACCESS_KEY, PRIVATE_KEY or CREDENTIAL |
| `high-entropy` | A long random base64 or hex string within 30 characters after a word such as `token` or `password` |

## What it keeps

Git commit hashes, SHA-256 and MD5 sums, UUIDs, ULIDs, package integrity hashes, file paths and
code that only mentions the names (`const token: string`, `TOKEN=$VAR`, `process.env.API_KEY`,
`max_tokens=4000`). A hex string of a hash length survives unless the keyword is right beside it.

## Limits

It is best effort. It cannot find a password written in prose, a secret with no recognisable shape
or one split across lines, and it will redact an occasional harmless string. Treat redacted output
as safer, not as safe.

## Speed

Every pattern uses bounded repetition and disjoint character classes, and private keys are found
with `indexOf` and a cursor that only moves forward. `src/redact.test.ts` runs 20 adversarial inputs
of about 1 MB (floods of `BEGIN` lines, keywords, quotes, colons and spaces) and fails any that takes
over 1.5 seconds.
