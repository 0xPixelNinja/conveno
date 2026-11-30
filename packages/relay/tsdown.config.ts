import { defineConfig } from "tsdown";

// One self-contained ES module for workerd: every dependency is bundled, wrangler deploys the
// output as is (`no_bundle` in wrangler.jsonc).
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "browser",
  dts: false,
  clean: true,
  sourcemap: true,
  target: "es2023",
  fixedExtension: false,
  deps: { alwaysBundle: [/./], onlyBundle: false },
});
