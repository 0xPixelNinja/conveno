# Contributing to Conveno

Conveno is pre-alpha. These are implemented: the protocol, daemon, client, core, MCP
server and CLI; the ACP host for headless workers; the relay, crypto and account-web packages; and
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
node packages/cli/dist/bin.js init
```

| Script | What it does |
|---|---|
| `pnpm lint` | Biome check (format, imports, lint) |
| `pnpm format` | Biome format, writes changes |
| `pnpm deps:check` | List outdated dependencies across the workspace (`pnpm outdated -r`); exits 1 when any are |
| `pnpm typecheck` | `tsc` in every package, through turbo |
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
  `adapters`, `e2e`, `site`, `release`, `repo`, `deps`.
- Use the body to say why, when the diff does not make it obvious.

Examples:

```
feat(protocol): add a message kind
fix(daemon): remove stale socket on startup
docs(repo): explain delivery tiers
```

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep the change focused. Unrelated cleanups go in a separate pull request.
3. Add or update tests, and docs where behaviour changes.
4. Make sure lint, typecheck, build and test pass.
5. Open the pull request. Its title follows the same Conventional Commits format as a commit, because
   it becomes the squash commit message. Fill in the template.
6. Respond to review. We squash merge once every CI job is green.

## Adding a CLI adapter

Adapters live in `packages/adapters/<cli>` and implement the `Adapter` interface from
`packages/core/src/adapter.ts`:

1. `detect(env)` reports whether the CLI is installed, its version and the config paths it uses.
2. `plan(env)` returns the `ConfigChange` list that adds the Conveno MCP server entry and hooks to the
   CLI's config. It is idempotent: empty when already installed. `conveno init` applies it and backs up
   every file it changes. `uninstallPlan(env, baseline?)` returns the reverse, for `conveno uninstall`; `baseline` holds the files as they were before the install when a backup exists, for `existedBefore` and `dropFromList`.
3. `hook(event, input, ctx)` handles a hook call from the CLI and returns its output. An adapter with
   `deliveryTier: "next_turn"` injects pending messages into the next turn. One with
   `deliveryTier: "inbox"` returns empty output, and the agent reads messages with the `inbox` tool.
   `conveno doctor` reports the tier.

Use only documented, official mechanisms. Start with the CLI adapter request issue template, and add
recorded hook payloads as test fixtures. Copy the layout of an existing adapter (`src/index.ts` plus
focused modules and tests).

### Checklist: every place a new CLI is added

A CLI is listed by hand in the places below. Grok is the worked example: each line names where Grok
is in that file, so `grep -n grok <file>` shows what to copy. `packages/cli/src/cli-coverage.test.ts`
fails when a CLI in `CLI_KINDS` is missing from the main entry in steps 3 to 7 and the README
tables; the "only when" items and the prose are on you. Run `pnpm typecheck` too: several
tables are `Record<CliKind, ...>`, so the compiler lists the ones you missed.

1. **The kind.** Add the id to `CLI_KINDS` in `packages/protocol/src/primitives.ts`. If the CLI
   changes the protocol, update `packages/protocol/PROTOCOL.md`.
2. **The adapter package.** Create `packages/adapters/grok` (`package.json` at the shared release
   version, `tsdown.config.ts`, `src/index.ts`, tests and fixtures) and run `pnpm install`. Add
   `"@conveno/adapter-grok": "workspace:*"` to `devDependencies` of `packages/cli/package.json`
   (the CLI bundles it; never put it under `dependencies`).
3. **Core tables** (`packages/core/src`):
   - `adapter.ts`: an entry in `ONE_WINDOW_PER_HOST`.
   - `spawn/table.ts`: an entry in `SPAWN_TABLE` (binaries, interactive flags, optional `acp` server,
     `docs` naming where each flag is documented), and `spawn/access.ts` if the CLI words its tool
     calls in a way the access filter must parse.
   - `compat.json`: `clis.grok.verified`, and `minimum` only for a concrete requirement. The README
     "Checked up to" table repeats these numbers.
   - `launcher.ts` and `worker-models.ts` only if the CLI has launcher quoting rules or its own model
     ids (Grok's `agentCommand` and `usesLauncher` take `"grok" | "antigravity"`).
4. **CLI package** (`packages/cli/src`):
   - `runtime.ts` and `hook-entry.ts`: import the adapter and add it to the `adapters` list in both.
   - `installers.ts`: `installPlan`, `extraDirs`, and `BINARIES`. `InstallCli` is `CliKind`, so the
     compiler flags the switches. Use only the vendor's own install route.
   - `tui/names.ts` (`TOOL_NAMES`, the display name), `tui/onboarding/copy.ts` (`TOOL_ORDER`,
     `SHORT_NAMES`) and `tui/onboarding/deps.ts` (the `PROCESS_NAMES` map).
   - Only when the CLI needs them: `hook-skip.ts` (Grok runs Claude's hooks, so `GROK_HOOK_EVENT`
     skips them), `watch.ts` and `main.ts` (Grok's idle-wake monitor), `uninstall.ts` (files the
     adapter leaves in the data folder).
   - `packages/cli/README.md` and `tui/DESIGN.md` where they list the tools.
5. **Real-CLI check** (`packages/e2e/real-cli`): `clis.ts` (`CLI_IDS`, `BIN`, `LABEL`, `oneShot`, the
   signed-out pattern), `wake.ts` (its start command), the pair and auto steps in `run.mjs`,
   `DEFAULT_CLIS` in `perm.mjs`, the `--clis` help text in `run.mjs`, `wake.mjs` and `perm.mjs`, and
   `real-cli/README.md`.
6. **Nightly compatibility check:** `scripts/compat/check.mjs` (`BINARY` and a `VENDOR` entry that
   checks the MCP server and hooks without signing in), `scripts/compat/install.mjs` (the
   vendor's install route and the folders it uses), and `.github/workflows/compat.yml` (the
   `cli` choice list and the `clis` matrix).
7. **Site** (`site/src`): the page `pages/docs/clis/grok.html`, its link in `nav.mjs`, a row in
   `pages/docs/clis/index.html` (three tables), `pages/index.html` (landing table),
   `pages/docs/delivery.html`, `pages/docs/spawn.html` (the access table) and `uninstall.html`,
   the CLI list in `commands.mjs` (`spawn`), plus the sentences that name the CLIs in
   `getting-started.html`, `troubleshooting.html` and the page descriptions. Run
   `node site/check-docs.mjs`.
8. **Reference sources:** `scripts/refs.json`, for the vendor's docs and source (`pnpm refs`).
9. **Root docs:** the tables in `README.md` (supported CLIs, delivery, what `init` changes, and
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
for `packages/relay` and `packages/account-web`. The brand assets in `brand/` are covered by `brand/LICENSE.md` and are not open
for reuse in other products.
