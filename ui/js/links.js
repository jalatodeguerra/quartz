// Ctrl+click on a link in a note: http, https and mailto addresses open in the system's browser
// (backend method app.open_url, which refuses everything else); a [[wikilink]] opens that note when
// the tree has a note of exactly that name (following links, and creating missing notes, is milestone 5).
import { EditorView } from "../vendor/codemirror.js";
import { request } from "./backend.js";
import { toast } from "./dom.js";
import { parseWikiTarget, findNote } from "./notes.js";
import { openFile } from "./tabs.js";

export function openExternal(url) {
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
  request("app.open_url", { url }).catch((e) => toast("Could not open the link: " + e.message));
}

export const linkClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0 || !(event.ctrlKey || event.metaKey)) return false;
    // The decorations carry the target as an attribute, so the DOM tells us what was clicked.
    const node = event.target instanceof Element ? event.target.closest("[data-url], [data-wiki]") : null;
    if (!node) return false;
    event.preventDefault();
    if (node.dataset.url !== undefined) {
      openExternal(node.dataset.url);
    } else {
      const { page } = parseWikiTarget(node.dataset.wiki);
      const path = findNote(page);
      if (path) openFile(path);
    }
    return true;
  },
});
