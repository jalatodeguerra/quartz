// Everything the Quartz UI uses from CodeMirror 6, re-exported from one module.
export { EditorState, Compartment, Transaction } from "@codemirror/state";
export { EditorView, lineNumbers, keymap, drawSelection } from "@codemirror/view";
export { history, historyKeymap, defaultKeymap, indentWithTab } from "@codemirror/commands";
export { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
export { markdown } from "@codemirror/lang-markdown";
export { syntaxHighlighting, HighlightStyle } from "@codemirror/language";
export { tags } from "@lezer/highlight";
