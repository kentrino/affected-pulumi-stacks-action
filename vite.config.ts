import { defineConfig } from "vite-plus";

export default defineConfig({
  staged: {
    "*": "vp check --fix",
  },
  fmt: {
    ignorePatterns: [
      "dist/**",
      "coverage/**",
      "pnpm-lock.yaml",
      "docs/**",
      "CHANGELOG.md",
      ".release-please-manifest.json",
    ],
  },
  lint: {
    ignorePatterns: ["dist/**", "coverage/**"],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
  pack: {
    entry: ["src/index.ts"],
    dts: false,
    format: ["esm"],
    platform: "node",
    sourcemap: false,
    fixedExtension: false,
    deps: {
      alwaysBundle: [/.*/],
      onlyBundle: false,
    },
  },
  run: {
    cache: true,
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
