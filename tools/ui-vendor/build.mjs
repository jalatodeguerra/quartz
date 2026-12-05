// Bundles entry.js into ../../ui/vendor/codemirror.js (minified ES module) and copies the
// Inter / JetBrains Mono WOFF2 files used by the UI into ../../ui/fonts.
import { build } from "esbuild";
import { rmSync } from "node:fs";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ui = resolve(here, "../../ui");

// Old chunks have other hashes: start clean.
rmSync(resolve(ui, "vendor"), { recursive: true, force: true });

await build({
  entryPoints: { codemirror: resolve(here, "entry.js") },
  // Code splitting: the many language modes of @codemirror/language-data become small chunks that are
  // only fetched when a note has a code block in that language (see ui/vendor/chunks/).
  outdir: resolve(ui, "vendor"),
  chunkNames: "chunks/[name]-[hash]",
  splitting: true,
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
