// Folding: headings (to the next heading of the same or a higher level), lists and nested items,
// code blocks, quotes and callouts, tables. The rules come from @codemirror/lang-markdown; this file
// only draws the arrow in the margin (shown on hover, always shown on a folded line) and the "…" that
// stands for the hidden lines.
import { Decoration, ViewPlugin, foldable, foldedRanges, codeFolding, foldKeymap, keymap, syntaxTree, foldEffect } from "../vendor/codemirror.js";
import { FoldWidget } from "./preview-widgets.js";

function buildArrows(view) {
  const { state } = view;
  const folded = new Set();
  foldedRanges(state).between(0, state.doc.length, (from) => { folded.add(state.doc.lineAt(from).number); });
  const out = [];
  for (const range of view.visibleRanges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) {
      const line = state.doc.line(n);
      const isFolded = folded.has(n);
      if (isFolded || foldable(state, line.from, line.to)) {
        out.push(Decoration.widget({ widget: new FoldWidget(isFolded), side: -10 }).range(line.from));
      }
    }
  }
  return Decoration.set(out, true);
}

const arrows = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildArrows(view); }
  update(u) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || foldedRanges(u.startState) !== foldedRanges(u.state)) {
      this.decorations = buildArrows(u.view);
    }
  }
}, { decorations: (v) => v.decorations });

/** Fold arrows, the fold keys (Ctrl+Shift+[ and ]) and the placeholder for folded text. */
export const folding = [
  codeFolding({
    placeholderDOM(view, onclick) {
      const chip = document.createElement("span");
      chip.className = "cm-fold-chip";
      chip.textContent = "…";
      chip.title = "Unfold";
      chip.addEventListener("click", onclick);
      return chip;
    },
  }),
  arrows,
  keymap.of(foldKeymap),
];

/** The ranges of callouts written "> [!type]-" (folded when the note is opened). */
export function initialFolds(state) {
  const effects = [];
  const doc = state.doc;
  const text = doc.toString();
  const re = /^[ \t]*>[ \t]?\[![A-Za-z0-9_-]+\]-/gm;
  let m;
  while ((m = re.exec(text))) {
    const line = doc.lineAt(m.index);
    const range = foldable(state, line.from, line.to);
    if (range) effects.push(foldEffect.of(range));
  }
  return effects;
}
