// The code languages Quartz highlights in fenced code blocks. Each one is a dynamic import(), which
// esbuild turns into a separate chunk (ui/vendor/chunks/) that the page fetches only when a note has a
// block in that language. A curated list instead of all of @codemirror/language-data keeps the vendor
// folder at a couple of dozen files. (Colibri itself is written by hand in ui/js/colibri-lang.js.)
import { LanguageDescription, LanguageSupport, StreamLanguage } from "@codemirror/language";

const legacy = (mode) => new LanguageSupport(StreamLanguage.define(mode));
const lazy = (name, alias, load) => LanguageDescription.of({ name, alias, load });

export const languages = [
  lazy("JavaScript", ["js", "jsx", "mjs", "cjs", "node"], () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true }))),
  lazy("TypeScript", ["ts", "tsx"], () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true, typescript: true }))),
  lazy("Python", ["py", "python3"], () => import("@codemirror/lang-python").then((m) => m.python())),
  lazy("Rust", ["rs"], () => import("@codemirror/lang-rust").then((m) => m.rust())),
  lazy("JSON", ["jsonc", "json5"], () => import("@codemirror/lang-json").then((m) => m.json())),
  lazy("HTML", ["htm", "xhtml", "svelte", "vue"], () => import("@codemirror/lang-html").then((m) => m.html())),
  lazy("XML", ["svg", "xsl", "plist"], () => import("@codemirror/lang-xml").then((m) => m.xml())),
  lazy("CSS", ["scss", "less"], () => import("@codemirror/lang-css").then((m) => m.css())),
  lazy("SQL", ["sqlite", "postgres", "mysql"], () => import("@codemirror/lang-sql").then((m) => m.sql())),
  lazy("YAML", ["yml"], () => import("@codemirror/lang-yaml").then((m) => m.yaml())),
  lazy("C", ["h"], () => import("@codemirror/lang-cpp").then((m) => m.cpp())),
  lazy("C++", ["cpp", "cc", "cxx", "hpp"], () => import("@codemirror/lang-cpp").then((m) => m.cpp())),
  lazy("Go", ["golang"], () => import("@codemirror/lang-go").then((m) => m.go())),
  lazy("Java", [], () => import("@codemirror/lang-java").then((m) => m.java())),
  lazy("Shell", ["bash", "sh", "zsh", "shell-session", "console"], () => import("@codemirror/legacy-modes/mode/shell").then((m) => legacy(m.shell))),
  lazy("PowerShell", ["ps1", "pwsh"], () => import("@codemirror/legacy-modes/mode/powershell").then((m) => legacy(m.powerShell))),
  lazy("TOML", [], () => import("@codemirror/legacy-modes/mode/toml").then((m) => legacy(m.toml))),
  lazy("Diff", ["patch"], () => import("@codemirror/legacy-modes/mode/diff").then((m) => legacy(m.diff))),
  lazy("Dockerfile", ["docker"], () => import("@codemirror/legacy-modes/mode/dockerfile").then((m) => legacy(m.dockerFile))),
];
