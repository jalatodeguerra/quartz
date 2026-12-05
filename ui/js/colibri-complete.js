// Colibri in the editor, backed by the Colibri language server (the backend's `code.complete` and
// `code.diagnose`): completions and red squiggles for compile errors, inside ```colibri blocks of notes
// and in the whole text of a `.colibri` file (the vault's scripts, which open in a tab like a note).
//
// Everything is position based: a block is sent as its own program (the text between the fences) and
// the answer's offsets are relative to it, so they are mapped back to the note here. The sandbox's
// modules are known to the server (`vault.`, `event.`, `app.` complete like the standard library does).
import {
  StateField, StateEffect, Decoration, EditorView, ViewPlugin, keymap, autocompletion, closeBrackets, closeBracketsKeymap,
  indentMore, indentLess, indentUnit, lineNumbers,
} from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { colibriLanguage } from "./colibri-lang.js";
import { colibriBlocks } from "./code-blocks.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WORD = /[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether the path is a Colibri source file (a vault script). */
export const isColibriFile = (path) => /\.colibri$/i.test(path || "");

/**
 * The program part of the document the position is in: `{ from, text }` where `from` is where the text
 * starts in the document. `whole` is a `.colibri` file; else the ```colibri block holding the position (not its fences).
 */
function programAt(state, pos, whole) {
  if (whole) return { from: 0, text: state.doc.toString() };
  const block = colibriBlocks(state).find((b) => pos > b.openTo && pos >= b.bodyFrom && pos <= b.bodyTo);
  return block ? { from: block.bodyFrom, text: state.doc.sliceString(block.bodyFrom, block.bodyTo) } : null;
}

/** True when the cursor is in the code of a colibri block (for the menu's look). */
export function colibriContext(state, pos) {
  return !!programAt(state, pos, false);
}

/** A CodeMirror completion source: `whole` for the editor of a `.colibri` file, else for the blocks of a note. */
export function colibriComplete(whole) {
  return async function colibriSource(context) {
    const { state, pos } = context;
    const program = programAt(state, pos, whole);
    if (!program) return null;
    const word = context.matchBefore(WORD);
    const dot = pos > 0 && state.doc.sliceString(pos - 1, pos) === ".";
    if (!word && !dot && !context.explicit) return null;
    // Typing fast: only the last question is sent.
    await sleep(60);
    if (context.aborted) return null;
    let items;
    try {
      items = await request("code.complete", { source: program.text, offset: pos - program.from });
    } catch (e) {
      return null;
    }
    if (context.aborted || !Array.isArray(items) || !items.length) return null;
    const options = items.map((it, i) => ({
      label: it.label,
      type: it.kind || "text",
      detail: it.detail,
      apply: it.apply,
      boost: -i / 1000,
    }));
    return { from: word ? word.from : pos, options, validFor: /^[A-Za-z0-9_]*$/ };
  };
}

// ---- squiggles for errors --------------------------------------------------------------------------------------

const setDiagnostics = StateEffect.define();

const diagnosticField = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) if (e.is(setDiagnostics)) value = e.value;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const DELAY = 800;

/** Asks the server for the errors of the programs in the document a moment after the text stops changing. */
function diagnostics(whole) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.timer = null;
      this.seq = 0;
      this.cache = new Map(); // program text -> [{from, to, message}] relative to it
      this.schedule();
    }

    update(u) {
      if (u.docChanged) this.schedule();
    }

    schedule() {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.run(), DELAY);
    }

    async run() {
      const seq = ++this.seq;
      const state = this.view.state;
      const programs = whole
        ? [{ from: 0, text: state.doc.toString() }]
        : colibriBlocks(state).filter((b) => b.body.trim()).map((b) => ({ from: b.bodyFrom, text: b.body }));
      const marks = [];
      for (const p of programs) {
        let found = this.cache.get(p.text);
        if (!found) {
          try {
            found = (await request("code.diagnose", { source: p.text })).filter((d) => d.severity === "error");
          } catch (e) {
            found = [];
          }
          if (this.cache.size > 40) this.cache.clear();
          this.cache.set(p.text, found);
        }
        // The text may have changed while the server worked: a newer run is on its way.
        if (seq !== this.seq || this.view.state.doc !== state.doc) return;
        for (const d of found) {
          const from = Math.min(p.from + d.from, state.doc.length);
          let to = Math.min(p.from + Math.max(d.to, d.from + 1), state.doc.length);
          if (to <= from) continue;
          marks.push(Decoration.mark({ class: "cm-diag-error", attributes: { title: d.message } }).range(from, to));
        }
      }
      this.view.dispatch({ effects: setDiagnostics.of(Decoration.set(marks, true)) });
    }

    destroy() {
      clearTimeout(this.timer);
      this.seq++;
    }
  });
  return [diagnosticField, plugin];
}

/** The squiggles for the colibri blocks of a note. */
export const blockDiagnostics = diagnostics(false);

// ---- the editor of a .colibri file ---------------------------------------------------------------------------------

/** Tab types the indentation (four spaces, the way Colibri code is written), or indents the selected lines. */
function codeTab(view) {
  if (view.state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
  view.dispatch(view.state.update(view.state.replaceSelection("    "), { scrollIntoView: true, userEvent: "input" }));
  return true;
}

/** What a `.colibri` file gets in place of the markdown extensions: the language, its completions and squiggles. */
export function codeFileSupport() {
  return [
    colibriLanguage,
    indentUnit.of("    "),
    closeBrackets(),
    keymap.of([...closeBracketsKeymap, { key: "Tab", run: codeTab }, { key: "Shift-Tab", run: indentLess }]),
    lineNumbers(),
    autocompletion({
      override: [colibriComplete(true)],
      icons: false,
      defaultKeymap: true,
      maxRenderedOptions: 40,
      tooltipClass: () => "cm-menu-code",
    }),
    diagnostics(true),
    EditorView.editorAttributes.of({ class: "cm-codefile" }),
  ];
}
