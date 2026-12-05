// Highlight styles. Colours are CSS variables (see css/editor.css) so the theme can change without
// rebuilding the editor. `codeStyle` colours the tokens of fenced code in any language; `previewProse`
// and `sourceProse` colour the markdown itself (live preview and source mode).
import { HighlightStyle, tags as t } from "../vendor/codemirror.js";

export const codeStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier, t.operatorKeyword, t.tagName], color: "var(--syn-kw)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName)), t.labelName], color: "var(--syn-fn)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName), t.attributeName, t.annotation], color: "var(--syn-ty)" },
  { tag: [t.string, t.character, t.special(t.string), t.regexp, t.attributeValue, t.inserted], color: "var(--syn-str)" },
  { tag: [t.number, t.special(t.brace), t.integer, t.float], color: "var(--syn-num)" },
  { tag: [t.atom, t.bool, t.null, t.self, t.escape, t.constant(t.variableName), t.standard(t.function(t.variableName))], color: "var(--syn-lit)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-com)", fontStyle: "italic" },
  { tag: [t.deleted], color: "var(--danger)" },
  { tag: [t.operator, t.punctuation, t.separator, t.bracket], color: "var(--soft)" },
]);

const markupFaint = { tag: [t.processingInstruction, t.contentSeparator], color: "var(--faint)" };

/** Live preview: sizes of headings come from line classes; here only weights and colours. */
export const previewProse = HighlightStyle.define([
  { tag: t.heading, fontWeight: "600" },
  { tag: t.heading1, fontWeight: "700" },
  { tag: t.strong, fontWeight: "650" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "var(--muted)" },
  { tag: [t.link, t.url], color: "var(--acc)" },
  markupFaint,
]);

/** Source mode: markdown as plain text with coloured syntax. */
export const sourceProse = HighlightStyle.define([
  { tag: t.heading, fontWeight: "600", color: "var(--acc)" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--acc)" },
  { tag: t.quote, color: "var(--soft)" },
  { tag: t.monospace, color: "var(--soft)" },
  markupFaint,
]);
