# conveno.dev

The launch site and docs at https://conveno.dev. Plain HTML and one CSS file, built by a small dependency-free script into `dist/` and served as static files by a Cloudflare Worker (`wrangler.jsonc`). Scripts are small enhancements served from `src/static` (the CSP allows no inline code): `theme.js` applies a saved theme before the first paint, `site.js` adds Copy buttons, the theme button, the billing toggle and the agenda line, and the landing page adds `map.js` (the live session map) and `grid.js` (the closing animation). Every page works with JavaScript off: the map shows a drawn snapshot, animations show their last frame, and the controls that need JavaScript are hidden. No tracking, no third-party requests, fonts self-hosted.

## Layout

| Path | What |
|---|---|
| `src/pages/**/*.html` | One fragment per page, with a header comment (`title`, `description`). `build.mjs` wraps it in the header, footer and docs sidebar. |
| `src/nav.mjs` | Site and docs navigation |
| `src/commands.mjs` | The command reference, rendered into `/docs/commands/` |
| `src/static/` | `site.css`, the scripts above, `_headers` (strict CSP), fonts (Bricolage Grotesque, Martian Mono, SIL OFL) |
| `src/partials/` | Fragments a page pulls in with `<!-- generate:name -->`: the plan cards, and `map-static.html`, the no-JS map snapshot |
| `snapshot-map.mjs` | Redraws `map-static.html` from `map.js`. Run it after changing the map, from a folder where `playwright` resolves |
| `build.mjs` | Builds `dist/`, copies the needed files from `brand/assets`, writes `sitemap.xml` and `robots.txt` |
| `check-docs.mjs` | Fails when `src/commands.mjs` drifts from `packages/cli/src/args.ts` |
| `check-links.mjs` | Fails on broken links or anchors, cross-origin loads, anything the CSP would block |
| `preview.mjs` | Local server with clean URLs and the CSP headers |

## CLI logos

`src/static/brands.svg` is one sprite (monochrome, `currentColor`), used as `<use href="/brands.svg#id">`. The logos belong to their owners and are shown only to say which tools Conveno works with.

- `claude`: Claude mark, from simple-icons 16.39.0 (CC0 1.0). Anthropic trademark.
- `codex`: OpenAI mark, from simple-icons 13.0.0 (CC0 1.0). OpenAI trademark.
- `opencode`: OpenCode mark, from simple-icons 16.39.0 (CC0 1.0). Trademark of its owner.
- `antigravity`: Google Antigravity mark, path taken from the official favicon at https://antigravity.google/favicon.svg. Google trademark.
- `grok`: Grok mark, path taken from the official Grok logo (the `#mark` paths of the grok.com wordmark SVG). xAI trademark.

## Commands

```sh
pnpm --filter @conveno/site build       # writes site/dist
pnpm --filter @conveno/site preview     # builds, then serves http://127.0.0.1:4173
pnpm --filter @conveno/site docs:check  # command list vs the CLI
pnpm --filter @conveno/site check       # docs:check, build and the link check (CI runs this)
```

## Deploy

From this folder, `npx wrangler deploy` runs the build and uploads `dist/`. It needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Brand files are copied from `brand/assets` at build time, so they cannot go stale.

## Honesty rule

The site claims only what is on `main`, or marks it with `<span class="tag soon">coming soon</span>`. When a feature merges, flip its marks and update `src/commands.mjs`.

## TODO: claims to flip at launch

Each item is built on a branch and written up from its pull request. Search the pages for `coming soon`.

- [x] Background workers and ACP adapters: `docs/spawn.html`, `docs/clis/index.html` (ACP table), `docs/clis/claude-code.html`, `docs/clis/codex.html`, `docs/security.html`, `docs/commands.html` (`CONVENO_ACP_<CLI>_CMD`), `docs/troubleshooting.html`, `src/commands.mjs` (`spawn`, `stop`, `init`).
- [x] OpenCode 2.x plugin (PR #24): `docs/clis/opencode.html`, `docs/delivery.html`, landing and `docs/clis/index.html` tables.
- [ ] Idle wake for Codex, Antigravity and Grok: the pages say "coming in the next release". Flip them in `docs/delivery.html`, `docs/clis/*`, and the landing and `docs/clis/index.html` tables when it ships.
- [ ] Relay and Pro (PR #12 and the account server). Remove the preview and test-mode wording only when the final 0.2.0 ships with Stripe live.
  - [x] Text matches the merged code: `privacy.html` (tables, tokens, reset devices, deletion order), `pricing.html` (price, trial, renewal, refunds).
  - [x] Checked against `main` while api.conveno.dev and relay.conveno.dev run with Stripe in test mode: `docs/pro.html`, `docs/security.html` relay section, `security.html`, landing pricing card and FAQ, `docs/commands.html` (`login`, `logout`, `account`, `devices`, `relay`), `docs/getting-started.html`, `docs/index.html`.
  - [x] `pricing.html`: preview wording and the test-mode note; price, trial, renewal and refund lines kept.
  - [ ] Flip at live payments (the final 0.2.0, not the rc): remove the "preview" tag and the "payments are in test mode" wording from `docs/pro.html`, `docs/getting-started.html`, `docs/index.html`, `index.html` (hero, pricing card, FAQ), `docs/commands.html` (`account`) and `pricing.html`; re-check the trial wording ("14-day trial, no card") against real Stripe.
- [x] Antigravity and Grok adapters (PR #13): `docs/clis/antigravity.html`, `docs/clis/grok.html`, tables on the landing page and `docs/clis/index.html`, the `init` summary text in `docs/getting-started.html`. Note the Grok hook-compat risk described on its page.
- [ ] `terms.html` and `privacy.html`: final text, no placeholders left; the owner publishes them without a lawyer's review.
- [x] Version and status wording: "Pre-alpha" is now "Preview" (the 0.2.0 release candidate) in the footer (`build.mjs`), hero, FAQ and `docs/index.html`.
- [ ] Mail aliases `security@conveno.dev` and `conduct@conveno.dev` must exist before launch.
