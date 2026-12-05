// Everything the Quartz UI uses from CodeMirror 6 and Lezer, re-exported from one module.
// (Bundled by build.mjs into ../../ui/vendor/codemirror.js plus lazily loaded language chunks.)
export { EditorState, EditorSelection, Compartment, Transaction, StateField, StateEffect, Prec, RangeSetBuilder, Facet } from "@codemirror/state";
export { EditorView, lineNumbers, keymap, drawSelection, Decoration, ViewPlugin, WidgetType } from "@codemirror/view";
export { history, historyKeymap, defaultKeymap, indentMore, indentLess, insertTab } from "@codemirror/commands";
export { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
export { markdown, markdownLanguage } from "@codemirror/lang-markdown";
export {
  syntaxHighlighting, HighlightStyle, syntaxTree, ensureSyntaxTree, syntaxTreeAvailable, foldable, foldedRanges, foldEffect, unfoldEffect,
  codeFolding, foldKeymap, StreamLanguage, LanguageDescription, indentUnit,
} from "@codemirror/language";
export { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion, closeCompletion, completionStatus } from "@codemirror/autocomplete";
export { languages as languageData } from "./languages.js";
export { tags } from "@lezer/highlight";
