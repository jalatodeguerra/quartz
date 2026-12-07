// `![[Projects.base]]` and `![[Ideas.canvas]]` on a line of their own: the database or the canvas, live, inside the note.
//
//  - `![[Projects.base#Board]]` shows the view of that name; `![[Projects.base|500]]` makes the scrolling part 500px high;
//  - `![[Ideas.canvas|600]]` is 600px high; `![[Ideas.canvas#Plan]]` frames the group labelled "Plan".
// The widgets only create the real views (base-view.js, canvas-view.js, in their "embed" mode) when they scroll into
// sight, and drop them again when CodeMirror removes the widget. `eq` makes CodeMirror keep the same DOM, and so the
// same live view, while the note is edited elsewhere.
import { WidgetType, EditorView } from "../vendor/codemirror.js";
import { state, fileTitle } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { openFile } from "./tabs.js";

const DEFAULT_CANVAS_H = 400;
const DEFAULT_TABLE_H = 12 * 31 + 32; // twelve rows and the header (the CSS has the same numbers)

/** The pane (index) a DOM node is in, so that "Open" opens the file there. */
function paneOf(node) {
  const i = state.panes.findIndex((p) => p.dom && p.dom.body && p.dom.body.contains(node));
  return i < 0 ? state.focus : i;
}

function openIn(node, path, e) {
  const mine = paneOf(node);
  if ((e.ctrlKey || e.metaKey) && state.split) openFile(path, 1 - mine);
  else openFile(path, mine);
}

export class EmbedWidget extends WidgetType {
  /** `kind` is "base" or "canvas"; `path` the file in the vault (null: not found, `name` is what was written). */
  constructor(kind, path, name, where, size) {
    super();
    this.kind = kind;
    this.path = path;
    this.name = name;
    this.where = where; // the `#Board` view or `#group` label
    this.size = size; // the `|500` height, 0 for the default
  }

  eq(o) { return o.kind === this.kind && o.path === this.path && o.name === this.name && o.where === this.where && o.size === this.size; }

  get estimatedHeight() { return this.kind === "canvas" ? this.size || DEFAULT_CANVAS_H : Math.min(this.size || DEFAULT_TABLE_H, 300) + 120; }

  ignoreEvent() { return true; }

  toDOM(view) {
    const wrap = el("div.cm-embed.cm-embed-" + this.kind);
    wrap.setAttribute("contenteditable", "false");
    if (!this.path) {
      wrap.classList.add("missing");
      wrap.append(el("span", { html: icon(this.kind === "canvas" ? "canvas" : "table", 22) }), el("span", {}, "File not found: " + this.name));
      return wrap;
    }
    wrap.dataset.path = this.path;
    if (!view.state.facet(EditorView.editable)) {
      // The hover preview of a note: a label, not a live view.
      wrap.classList.add("static");
      wrap.append(el("span", { html: icon(this.kind === "canvas" ? "canvas" : "table", 16) }), el("span.cm-embed-name", {}, fileTitle(this.path)), el("span.cm-embed-kind", {}, this.kind === "canvas" ? "Canvas" : "Database"));
      return wrap;
    }
    if (this.size) wrap.style.setProperty("--embed-h", this.size + "px"); // the board's height, the table's longest scroll
    const body = el("div.cm-embed-body");
    if (this.kind === "canvas") body.style.height = (this.size || DEFAULT_CANVAS_H) + "px";
    else wrap.style.minHeight = "120px";
    wrap.append(body);
    wrap.addEventListener("keydown", (e) => {
      // Esc gives the keyboard back to the note (a cell being edited or a selected card use Esc first).
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); view.focus(); }
    });

    let inst = null;
    let gone = false;
    const measure = () => { if (!gone) view.requestMeasure(); };
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(wrap);
    const mount = async () => {
      if (gone) return;
      if (this.kind === "base") {
        const { createBaseView } = await import("./base-view.js");
        if (gone) return;
        body.classList.add("base-view", "bv-embed");
        inst = createBaseView(body, { paneIndex: () => paneOf(wrap), embed: { view: this.where, onOpen: (e) => openIn(wrap, this.path, e), onSize: measure } });
        await inst.show(this.path);
      } else {
        const { createCanvasView } = await import("./canvas-view.js");
        if (gone) return;
        body.classList.add("canvas-host");
        inst = createCanvasView(body, { paneIndex: () => paneOf(wrap), embed: true });
        wrap.prepend(this.header(wrap, () => inst));
        await inst.show(this.path, { group: this.where });
      }
      measure();
    };
    let io = null;
    if (typeof IntersectionObserver === "function") {
      io = new IntersectionObserver((entries) => {
        if (!entries.some((en) => en.isIntersecting)) return;
        io.disconnect();
        io = null;
        mount();
      }, { rootMargin: "300px" });
      io.observe(wrap);
    } else {
      mount();
    }
    wrap._unmount = () => {
      gone = true;
      if (io) io.disconnect();
      if (ro) ro.disconnect();
      if (inst) inst.destroy();
      inst = null;
    };
    return wrap;
  }

  header(wrap, get) {
    const edit = el("button.cm-embed-btn", { type: "button", "aria-pressed": "false", title: "Edit this canvas here", onclick: () => {
      const inst = get();
      const on = !inst.isEditable();
      inst.setEditable(on);
      edit.setAttribute("aria-pressed", String(on));
      edit.classList.toggle("on", on);
      edit.lastChild.textContent = on ? "Done" : "Edit";
    } }, el("span", { html: icon("pencil", 13) }), el("span", {}, "Edit"));
    const fit = el("button.cm-embed-btn", { type: "button", title: "Zoom to fit", onclick: () => get().fitGroup() }, el("span", { html: icon("fit", 13) }), el("span", {}, "Fit"));
    const open = el("button.cm-embed-btn", { type: "button", title: "Open the canvas in a tab (Ctrl+click: other pane)", onclick: (e) => openIn(wrap, this.path, e) }, el("span", { html: icon("external", 13) }), el("span", {}, "Open"));
    return el("div.cm-embed-head", {}, el("span.cm-embed-ic", { html: icon("canvas", 16) }), el("span.cm-embed-name", {}, fileTitle(this.path)), el("span.cm-embed-spacer"), edit, fit, open);
  }

  destroy(dom) { if (dom._unmount) dom._unmount(); }
}
