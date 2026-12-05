// The outline pane: the headings of the shown note, indented by level, rebuilt a moment after you stop
// typing. Click one to jump there; the heading that contains the cursor is highlighted.
import { el } from "./dom.js";
import { onEditorChange, shownState, jumpTo } from "./editor.js";
import { headingsOf } from "./headings.js";

export { headingsOf };

const DEBOUNCE_MS = 200;

export function initOutline(host) {
  let headings = [];
  let items = [];
  let timer = null;

  function rebuild() {
    const st = shownState();
    headings = st ? headingsOf(st) : [];
    if (!headings.length) {
      host.replaceChildren(el("div.panel-empty", {}, st ? "No headings in this note." : "No note open."));
      items = [];
      return;
    }
    items = headings.map((h) => el("button.row.outline-item", {
      type: "button",
      "data-level": h.level,
      "data-pos": h.from,
      title: h.text,
      style: `padding-left: ${8 + (h.level - 1) * 12}px`,
      onclick: () => jumpTo(h.from),
    }, h.text || "(empty heading)"));
    host.replaceChildren(...items);
    highlight();
  }

  /** Marks the last heading at or before the cursor. */
  function highlight() {
    const st = shownState();
    if (!st) return;
    const head = st.selection.main.head;
    let current = -1;
    headings.forEach((h, i) => { if (h.from <= head) current = i; });
    items.forEach((b, i) => {
      if (i === current) b.setAttribute("aria-current", "location");
      else b.removeAttribute("aria-current");
    });
  }

  onEditorChange((kind) => {
    if (kind === "selection") { highlight(); return; }
    clearTimeout(timer);
    if (kind === "shown") { rebuild(); return; }
    timer = setTimeout(rebuild, DEBOUNCE_MS);
    highlight();
  });
  rebuild();
}
