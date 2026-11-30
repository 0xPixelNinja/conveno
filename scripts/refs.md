# Reference library

`pnpm refs` builds `reference/`, a read-only library of other AI coding CLIs, their protocol specs
and their docs. Conveno connects sessions from many CLIs, so we need to see how each one handles
hooks, MCP config, plugins, session storage, server APIs and headless modes.

`reference/` is git-ignored. It must never be committed and never ends up in the npm package.

## Usage

```sh
pnpm refs                       # fetch everything pinned in scripts/refs.json
pnpm refs --only codex,amp      # only these ids (matches sources, bundles and docs)
pnpm refs --list                # print the manifest
pnpm refs --force               # refetch even when current
```

The script is idempotent. Sources and bundles are pinned to an exact tag, commit or npm version
and are skipped when already at that pin. Docs are not versioned, so they are fetched once per day.
Output: `reference/src/<id>` (shallow git clones), `reference/bundles/<id>` (extracted npm
tarballs), `reference/docs/<id>` (llms.txt files) and a generated `reference/INDEX.md`.

To update an entry, change its pin in `scripts/refs.json` (never use "latest") and re-run.

## Rules

- Read only. Never copy code from `reference/` into Conveno. Write our own implementation from
  what the behavior shows.
- Respect each license. `INDEX.md` lists the license of every entry.
- Closed bundles (`reference/bundles`) are for interoperability study only. Do not redistribute
  them. They are fetched with `npm pack` and unpacked with `tar`. Their code is never installed
  or run, and install scripts never execute. The native binaries are read with `strings` or
  `grep -a`.
- A finding from a bundle must be confirmed by running the real CLI before Conveno relies on it.
- Do not read or print credential files of any CLI (for example `~/.codex/auth.json`).
- Docs are plain HTTPS GETs with a generic User-Agent.
