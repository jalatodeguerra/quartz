// Quick switcher (Ctrl+O): fuzzy search over every file in the vault.
import { state, fileTitle } from "./state.js";
import { el } from "./dom.js";
import { fileIcon } from "./icons.js";
import { openModal } from "./modal.js";
import { openFile } from "./tabs.js";

/**
 * Subsequence match of `query` in `text` (both compared lower case).
 * Returns { score, positions } or null. Consecutive runs and word starts score higher.
 */
export function fuzzy(query, text) {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  const positions = [];
  let score = 0;
  let from = 0;
  let prev = -2;
  for (const ch of q) {
    const i = s.indexOf(ch, from);
    if (i < 0) return null;
    positions.push(i);
    score += 1;
    if (i === prev + 1) score += 3;
    if (i === 0 || /[\s\/_\-.]/.test(s[i - 1])) score += 2;
    prev = i;
    from = i + 1;
  }
  score -= (positions[positions.length - 1] - positions[0]) * 0.1; // tight matches win
  return { score, positions };
}

export function highlight(text, positions) {
  const set = new Set(positions);
  const out = [];
  let run = "";
  let inMark = false;
  const flush = () => {
    if (!run) return;
    out.push(inMark ? el("mark", {}, run) : run);
    run = "";
  };
  [...text].forEach((ch, i) => {
    const m = set.has(i);
    if (m !== inMark) { flush(); inMark = m; }
    run += ch;
  });
  flush();
  return out;
}

function search(query, accept = null) {
  const files = [...state.files.values()].filter((n) => n.kind === "file" && !n.virtual && (!accept || accept(n)));
  const q = query.trim();
  if (!q) {
    return files.sort((a, b) => a.path.toLowerCase().localeCompare(b.path.toLowerCase())).slice(0, 60).map((node) => ({ node, titlePos: [], pathPos: [] }));
  }
  const hits = [];
  for (const node of files) {
    const title = fileTitle(node.path);
    const dirLen = node.path.length - node.name.length;
    const byTitle = fuzzy(q, title);
    const byPath = fuzzy(q, node.path);
    if (!byTitle && !byPath) continue;
    // A match in the file name beats one that only works across the whole path.
    const score = byTitle ? byTitle.score + 10 : byPath.score;
    const pathPos = byPath ? byPath.positions.filter((p) => p < dirLen) : [];
    hits.push({ node, score, titlePos: byTitle ? byTitle.positions : [], pathPos });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 60);
}

/** The quick switcher. With `onPick(path)` it picks a file for the caller instead of opening it (`placeholder` words the prompt, `accept(node)` limits the files). */
export function openSwitcher({ onPick, placeholder, accept } = {}) {
  openModal("switcher", { top: true }, (close) => {
    let results = [];
    let sel = 0;
    const input = el("input", { id: "switcher-input", placeholder: placeholder || "Find a note…", "data-autofocus": "1", autocomplete: "off", spellcheck: "false", "aria-label": placeholder || "Find a note" });
    const list = el("div.switcher-list", { role: "listbox" });

    function pick(r) {
      close();
      if (onPick) onPick(r.node.path); else openFile(r.node.path);
    }

    function render() {
      if (!results.length) {
        list.replaceChildren(el("div.sw-empty", {}, input.value.trim() ? "No matching notes" : "This vault has no files yet."));
        return;
      }
      list.replaceChildren(...results.map((r, i) => {
        const dir = r.node.path.slice(0, r.node.path.length - r.node.name.length).replace(/\/$/, "");
        return el("button.sw-item" + (i === sel ? ".sel" : ""), {
          role: "option", "aria-selected": String(i === sel), "data-path": r.node.path,
          onclick: () => pick(r), onmousemove: () => { if (sel !== i) { sel = i; mark(); } },
        },
          el("span.sw-title", {}, el("span", { style: "display:flex", html: fileIcon(r.node, 14) }), el("span", {}, ...highlight(fileTitle(r.node.path), r.titlePos))),
          el("span.sw-path", {}, ...highlight(dir, r.pathPos)));
      }));
    }

    function mark() {
      [...list.children].forEach((c, i) => {
        c.classList.toggle("sel", i === sel);
        c.setAttribute("aria-selected", String(i === sel));
      });
      const cur = list.children[sel];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
    }

    input.addEventListener("input", () => { results = search(input.value, accept); sel = 0; render(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!results.length) return;
        sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
        mark();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (results[sel]) pick(results[sel]);
      }
    });

    results = search("", accept);
    render();
    return el("div.dialog.switcher", { role: "dialog", "aria-label": "Quick switcher" },
      el("div.switcher-top", {}, input, el("button.esc", { onclick: close, "aria-label": "Close" }, "Esc")),
      list);
  });
}
