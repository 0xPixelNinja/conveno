import { fileURLToPath } from "node:url";
import { defineConfig } from "tsdown";

const source = (pkg: string) => fileURLToPath(new URL(`../${pkg}/src/index.ts`, import.meta.url));

// One self-contained ES module for workerd: every dependency is bundled, wrangler deploys the
// output as is (`no_bundle` in wrangler.jsonc). Only the runtime's own `cloudflare:` modules stay
// imports. The workspace packages are bundled from their sources, never from a possibly stale
// dist. Minified; the deploy uploads no source maps, so none are built.
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "browser",
  dts: false,
  clean: true,
  minify: true,
  alias: { "@conveno/crypto": source("crypto"), "@conveno/protocol": source("protocol") },
  target: "es2023",
  fixedExtension: false,
  deps: {
    alwaysBundle: (id) => !id.startsWith("cloudflare:"),
    neverBundle: [/^cloudflare:/],
    onlyBundle: false,
  },
});
