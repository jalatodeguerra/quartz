// Bundles entry.js into ../../ui/vendor/codemirror.js (minified ES module) and copies the
// Inter / JetBrains Mono WOFF2 files used by the UI into ../../ui/fonts.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ui = resolve(here, "../../ui");

await build({
  entryPoints: [resolve(here, "entry.js")],
  outfile: resolve(ui, "vendor/codemirror.js"),
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  legalComments: "none",
});

mkdirSync(resolve(ui, "fonts"), { recursive: true });
const fonts = [
  ["@fontsource/inter", "inter-latin-400-normal.woff2", "inter-400.woff2"],
  ["@fontsource/inter", "inter-latin-500-normal.woff2", "inter-500.woff2"],
  ["@fontsource/inter", "inter-latin-600-normal.woff2", "inter-600.woff2"],
  ["@fontsource/inter", "inter-latin-700-normal.woff2", "inter-700.woff2"],
  ["@fontsource/jetbrains-mono", "jetbrains-mono-latin-400-normal.woff2", "jetbrains-mono-400.woff2"],
];
for (const [pkg, file, out] of fonts) {
  copyFileSync(resolve(here, "node_modules", pkg, "files", file), resolve(ui, "fonts", out));
}
console.log("built ui/vendor/codemirror.js and ui/fonts");
