// The markdown language of the editor: CommonMark plus GFM (tables, task lists, strikethrough,
// autolinks), [[wikilinks]] / ![[embeds]], and syntax highlighting inside fenced code blocks (the
// languages load lazily, the first time a block needs one; Colibri is built in).
import { markdown, markdownLanguage, LanguageDescription, languageData } from "../vendor/codemirror.js";
import { colibriLanguage } from "./colibri-lang.js";

const OPEN = 91; // [
const CLOSE = 93; // ]
const BANG = 33; // !

/**
 * Inline parser for [[Note]], [[Note|alias]], [[Note#Heading]] and ![[file.png]]. The syntax tree gets
 * WikiLink (or WikiEmbed) > WikiMark, WikiTarget, [WikiMark("|"), WikiAlias], WikiMark. It runs before
 * the built-in Link parser, which would otherwise take "[Note]" for a link.
 */
const wikilink = {
  defineNodes: ["WikiLink", "WikiEmbed", "WikiMark", "WikiTarget", "WikiAlias"],
  parseInline: [{
    name: "WikiLink",
    before: "Link",
    parse(cx, next, pos) {
      const embed = next === BANG;
      const start = embed ? pos + 1 : pos;
      if ((embed && cx.char(start) !== OPEN) || cx.char(start) !== OPEN || cx.char(start + 1) !== OPEN) return -1;
      // Find the closing "]]" on the same line, with no brackets in between.
      const text = cx.slice(start + 2, Math.min(cx.end, start + 2 + 300));
      let len = 0;
      while (len < text.length && text[len] !== "\n" && text[len] !== "[" && text[len] !== "]") len++;
      if (len === 0 || text[len] !== "]" || text[len + 1] !== "]") return -1;
      const inner = start + 2;
      const close = inner + len;
      const bar = text.indexOf("|");
      const parts = [cx.elt("WikiMark", pos, inner)];
      if (bar >= 0 && bar < len) {
        parts.push(cx.elt("WikiTarget", inner, inner + bar), cx.elt("WikiMark", inner + bar, inner + bar + 1), cx.elt("WikiAlias", inner + bar + 1, close));
      } else {
        parts.push(cx.elt("WikiTarget", inner, close));
      }
      parts.push(cx.elt("WikiMark", close, close + 2));
      return cx.addElement(cx.elt(embed ? "WikiEmbed" : "WikiLink", pos, close + 2, parts));
    },
  }],
};

/** The names offered after ``` (and recognised in the info string), Colibri first. */
export const FENCE_LANGUAGES = [
  "colibri", "js", "ts", "python", "rust", "json", "html", "css", "bash", "sql", "yaml", "toml", "c", "cpp", "go", "java", "xml", "powershell", "diff", "dockerfile", "markdown", "text",
];

function codeLanguage(info) {
  const name = (info || "").trim().toLowerCase();
  if (name === "colibri" || name === "cb") return colibriLanguage;
  return LanguageDescription.matchLanguageName(languageData, name, true);
}

/** The extension for markdown notes. */
export function markdownSupport() {
  return markdown({ base: markdownLanguage, extensions: [wikilink], codeLanguages: codeLanguage });
}
