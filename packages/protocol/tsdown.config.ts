import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/account-api.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node24",
  fixedExtension: false,
});
