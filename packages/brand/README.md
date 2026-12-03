# @conveno/brand

Brand tokens and terminal theme for the CLI and the web apps.

Everything here is generated from `brand/` by `scripts/generate.mjs` (the turbo `generate` task); nothing is copied by hand.
`brand/tokens.json` is the source of truth.

| Export | What |
|---|---|
| `tokens` | all of `tokens.json` as a typed const |
| `@conveno/brand/tokens.json` | `tokens.json` |
| `createTheme()` | terminal theme: `paint(role, text)`, `bold`, `glyph(name)`, `status(name)`, `mark()` |
| `detectColorLevel`, `detectUnicode`, `detectBackground` | the environment checks behind `createTheme` |

Terminal behaviour follows `brand/components/terminal.md`:

- Colour level: `NO_COLOR`, then `FORCE_COLOR=0..3`, then the `color` option, TTY, `COLORTERM`, `TERM`.
- ASCII glyphs when `CONVENO_ASCII=1`, on Windows older than 10 build 18362, on a non-UTF-8 locale or `TERM=linux`.

```ts
import { createTheme } from "@conveno/brand";

const t = createTheme();
console.log(`${t.mark()} ${t.bold("conveno")}`);
console.log(`${t.status("ok")} daemon running`);
```
