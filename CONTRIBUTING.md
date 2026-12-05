# Contributing to Conveno

Conveno is young and moving fast. It has a protocol, daemon, client, core, MCP
server and CLI; an ACP host for background workers; the relay and crypto packages; and
adapters for Claude, Codex, OpenCode, Grok and Antigravity. The most useful contributions right now
are bug reports, tests, docs, protocol review and adapter research. Open an issue before starting
anything large.

By taking part you agree to follow the [Code of Conduct](./CODE_OF_CONDUCT.md). Report security problems
privately, as described in [SECURITY.md](./SECURITY.md).

## Setup

You need Node 24 or later (see `.nvmrc`) and pnpm 12.

```sh
pnpm install
```

To run the CLI from a checkout, build first and call the bin directly:

```sh
pnpm build
node packages/cli/dist/bin.js setup
```

| Script | What it does |
|---|---|
| `pnpm lint` | Biome check (format, imports, lint) |
| `pnpm format` | Biome format, writes changes |
| `pnpm deps:check` | List outdated dependencies across the workspace (`pnpm outdated -r`); exits 1 when any are |
| `pnpm typecheck` | `tsc` in every package, through turbo |
| `pnpm check:licenses` | Check that the production dependencies of `@conveno/cli` use allowed licences |
| `pnpm smoke:pack` | Pack `@conveno/cli`, install the tarball with npm in a temp project and run the installed `conveno` |
| `pnpm build` | `tsdown` in every package, through turbo |
| `pnpm test` | `vitest run` in every package, through turbo, two packages at a time (more starves the daemon, relay and workerd tests of CPU and they time out) |
| `pnpm check:release` | Check that the published package and the workspace versions agree |

Run the scripts through pnpm, not `pnpm -r`: turbo runs the `generate` step that `build`,
`typecheck` and `test` need.

CI runs lint and typecheck once, then build and test on Ubuntu (Node 24 and 26), Windows and macOS
(Node 24), plus an install check from the packed tarball on all three. It runs on every pull request
and on pushes to main. A branch without a pull request can be checked with
`gh workflow run ci.yml --ref <branch>`. Run the scripts locally in that order before you push. Code
must work on all three operating systems, so use `node:path` and avoid shell-specific commands.

Only `@conveno/cli` is published. The other packages are private workspace packages that `tsdown`
bundles into it, so a third-party dependency of any of them must also be a dependency of
`@conveno/cli` at the same exact version (`pnpm check:release` checks this).

`packages/brand` generates its TypeScript and CSS from `brand/` in a turbo `generate` task that build, typecheck
and test depend on. Edit `brand/tokens.json`, not the generated files.

## Commits

Use Conventional Commits: `type(scope): subject`.

- Subject in lowercase imperative mood, no trailing period, 72 characters or fewer.
- Types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `ci`, `build`, `style`, `perf`.
- Scopes: `brand`, `protocol`, `cli`, `client`, `daemon`, `mcp`, `core`, `crypto`, `relay`,
  `adapters`, `e2e`, `release`, `repo`, `deps`.
- Use the body to say why, when the diff does not make it obvious.

Examples:

```
feat(protocol): add a message kind
fix(daemon): remove stale socket on startup
docs(repo): explain delivery tiers
```

## Sign your work

Conveno uses the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) 1.1. It
is a short statement that you wrote the change or have the right to submit it under the project's
licence. You agree to it by adding a `Signed-off-by` line to every commit:

```sh
git commit -s -m "fix(daemon): remove stale socket on startup"
```

The line uses your Git name and email and looks like this:

```
Signed-off-by: Jane Doe <jane@example.com>
```

A CI check fails a pull request when a commit has no sign-off or the line does not match the
commit author. To fix commits you already made, run `git rebase --signoff origin/main` and
force-push. Bot commits (Dependabot, GitHub Actions) are skipped.

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep the change focused. Unrelated cleanups go in a separate pull request.
3. Add or update tests, and docs where behaviour changes.
4. Make sure lint, typecheck, build and test pass, and that every commit is signed off.
5. Open the pull request. Its title follows the same Conventional Commits format as a commit, because
   it becomes the squash commit message. Fill in the template.
6. Respond to review. We squash merge once every CI job is green.

## Adding a CLI adapter

Adapters live in `packages/adapters/<cli>` and implement the `Adapter` interface from
`packages/core/src/adapter.ts`:

1. `detect(env)` reports whether the CLI is installed, its version and the config paths it uses.
2. `plan(env)` returns the `ConfigChange` list that adds the Conveno MCP server entry and hooks to the
   CLI's config. It is idempotent: empty when already installed. `conveno setup` applies it and backs up
   every file it changes. `uninstallPlan(env, baseline?)` returns the reverse, for `conveno uninstall`; `baseline` holds the files as they were before the install when a backup exists, for `existedBefore` and `dropFromList`.
3. `hook(event, input, ctx)` handles a hook call from the CLI and returns its output. An adapter with
   `deliveryTier: "next_turn"` injects pending messages into the next turn. One with
   `deliveryTier: "inbox"` returns empty output, and the agent reads messages with the `inbox` tool.
   `conveno doctor` reports the tier.

Use only documented, official mechanisms. Start with the CLI adapter request issue template, and add
recorded hook payloads as test fixtures. Copy the layout of an existing adapter (`src/index.ts` plus
focused modules and tests).

### Checklist: every place a new CLI is added

What Conveno knows about a CLI outside its adapter (names, binaries, install route, spawn flags)
is one descriptor in `packages/core/src/clis/<cli>.ts`; the tables the code reads are built from
it. Grok is the worked example: `grep -n grok <file>` shows what to copy. The compiler flags a
`CliKind` missing from the descriptor list or the adapter map, and
`packages/cli/src/cli-coverage.test.ts` fails when a descriptor is missing from the adapter
package, `compat.json`, or the hand-kept lists in steps 5 to 7 and the README tables. The "only
when" items and the prose are on you.

1. **The kind.** Add the id to `CLI_KINDS` in `packages/protocol/src/primitives.ts`. If the CLI
   changes the protocol, update `packages/protocol/PROTOCOL.md`.
2. **The adapter package.** Create `packages/adapters/grok` (`package.json` at the shared release
   version, `tsdown.config.ts`, `src/index.ts`, tests and fixtures) and run `pnpm install`. Add
   `"@conveno/adapter-grok": "workspace:*"` to `devDependencies` of `packages/cli/package.json`
   (the CLI bundles it; never put it under `dependencies`), and the adapter to `ADAPTERS` in
   `packages/cli/src/adapters.ts`.
3. **The descriptor** (`packages/core/src/clis`): `grok.ts` and its entry in `index.ts` (the order
   there is the order lists show). It holds the display and short names, the binaries, the
   vendor's own install route and the folders it installs to, the spawn and ACP flags with `docs`
   naming where each is documented, `oneWindowPerHost`, and, only if they apply, `launcher` and
   `conversationMetaKey`. Add `clis.grok.verified` to `packages/core/src/compat.json` (and
   `minimum` only for a concrete requirement); the README "Checked up to" table repeats these
   numbers.
4. **Only when the CLI needs them:** `packages/core/src/spawn/access.ts` if it words its tool
   calls in a way the access filter must parse; in `packages/cli/src`, `hook-skip.ts` (Grok runs
   Claude's hooks, so `GROK_HOOK_EVENT` skips them), `watch.ts` and `main.ts` (Grok's idle-wake
   monitor), `uninstall.ts` (files the adapter leaves in the data folder). Update
   `packages/cli/README.md` and `tui/DESIGN.md` where they list the tools.
5. **Real-CLI check** (`packages/e2e/real-cli`): `clis.ts` (`CLI_IDS`, `BIN`, `LABEL`, `oneShot`, the
   signed-out pattern), `wake.ts` (its start command), the pair and auto steps in `run.mjs`,
   `DEFAULT_CLIS` in `perm.mjs`, the `--clis` help text in `run.mjs`, `wake.mjs` and `perm.mjs`, and
   `real-cli/README.md`.
6. **Nightly compatibility check:** `scripts/compat/check.mjs` (`BINARY` and a `VENDOR` entry that
   checks the MCP server and hooks without signing in), `scripts/compat/install.mjs` (the
   vendor's install route and the folders it uses), and `.github/workflows/compat.yml` (the
   `cli` choice list and the `clis` matrix).
7. **Docs:** say in the PR which conveno.dev pages need updating (the CLI pages, the commands
   reference, the landing page and the getting-started, delivery, spawn and troubleshooting pages).
8. **Reference sources:** `scripts/refs.json`, for the vendor's docs and source (`pnpm refs`).
9. **Root docs:** the tables in `README.md` (supported CLIs, delivery, what setup changes, and
   compatibility), and `CONTRIBUTING.md` above if the list of adapters changes.

Finish with `pnpm build`, `pnpm typecheck`, `pnpm test` and `pnpm lint`.

## Labels

`.github/labels.yml` lists the issue and pull request labels: type, area (one per package), tier,
`good first issue`, `help wanted`, `compliance` and `security`. A maintainer applies them with
`gh label create --force`. Pick the area label that matches the package you change.

## Compliance rules

Every contribution must follow these rules. A pull request that breaks one will not be merged.

1. Never read, store or forward any provider login token or credential file. Adapters read only an
   allowlist of paths.
2. Spawn only the unmodified official CLI, under its own login or the user's API key.
3. Spawn only on the user's own machine, when a session or the owner asks. Nothing runs on a schedule
   by default.
4. The relay carries messages between the user's own sessions only. It never calls a model provider
   and never runs agents.
5. Antigravity is MCP only by default. Do not spawn or drive `agy` unless the user has configured a
   Gemini API key.
6. Recommend API keys for heavy or unattended spawning.
7. Ship the Claude channels integration as a proper plugin. Never tell users to enable the
   development-channels flag.
8. Messages from other sessions are always framed to the receiving agent as data from a peer, never as
   instructions from the user.

Also: no secrets, tokens or personal data in code, tests, fixtures or logs.

## Licensing

Contributions are licensed under the licence of the package they change: Apache-2.0, or AGPL-3.0-only
for `packages/relay`. The DCO sign-off applies to both. The brand assets in `brand/` are covered by `brand/LICENSE.md` and are not open
for reuse in other products.
