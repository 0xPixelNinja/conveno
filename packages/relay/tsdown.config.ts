import { defineConfig } from "tsdown";

// One self-contained ES module for workerd: every dependency is bundled, wrangler deploys the
// output as is (`no_bundle` in wrangler.jsonc). Only the runtime's own `cloudflare:` modules stay
// imports. Minified; the deploy uploads no source maps, so none are built.
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "browser",
  dts: false,
  clean: true,
  minify: true,
  target: "es2023",
  fixedExtension: false,
  deps: {
    alwaysBundle: (id) => !id.startsWith("cloudflare:"),
    neverBundle: [/^cloudflare:/],
    onlyBundle: false,
  },
});
