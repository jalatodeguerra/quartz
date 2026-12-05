// Command palette (Ctrl+P): every command of the registry (commands.js), fuzzy matched by name. The
// commands used last come first (and break ties while typing); each row shows its group on the left and
// its hotkey on the right. Enter runs the selected one, Esc and a click outside close it.
import { el } from "./dom.js";
import { openModal } from "./modal.js";
import { paletteCommands, runCommand, recentCommandIds } from "./commands.js";
import { fuzzy, highlight } from "./switcher.js";

const MAX_ROWS = 80;

/** The commands to show for `query`: [{ cmd, pos }] best first. */
export function rankCommands(query) {
  const cmds = paletteCommands();
  const recent = recentCommandIds();
  const rank = (c) => { const i = recent.indexOf(c.id); return i < 0 ? Infinity : i; };
  const q = query.trim();
  if (!q) {
    return cmds
      .map((cmd, i) => ({ cmd, pos: [], r: rank(cmd), i }))
      .sort((a, b) => (a.r === b.r ? a.i - b.i : a.r - b.r))
      .slice(0, MAX_ROWS);
  }
  const hits = [];
  for (const cmd of cmds) {
    const m = fuzzy(q, cmd.name);
    if (!m) continue;
    const r = rank(cmd);
    hits.push({ cmd, pos: m.positions, score: m.score + (r === Infinity ? 0 : Math.max(0, 6 - r * 0.5)) });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, MAX_ROWS);
}

export function openPalette() {
  openModal("palette", { top: true }, (close) => {
    let rows = [];
    let sel = 0;
    const input = el("input", { id: "palette-input", placeholder: "Type a command…", "data-autofocus": "1", autocomplete: "off", spellcheck: "false", "aria-label": "Type a command", role: "combobox", "aria-expanded": "true", "aria-controls": "palette-list" });
    const list = el("div.switcher-list.palette-list", { id: "palette-list", role: "listbox" });

    function pick(row) {
      close();
      runCommand(row.cmd.id);
    }

    function render() {
      if (!rows.length) {
        list.replaceChildren(el("div.sw-empty", {}, "No matching commands"));
        return;
      }
      list.replaceChildren(...rows.map((r, i) => el("button.sw-item.pal-item" + (i === sel ? ".sel" : ""), {
        role: "option", "aria-selected": String(i === sel), "data-id": r.cmd.id, title: r.cmd.desc || r.cmd.name,
        onclick: () => pick(r), onmousemove: () => { if (sel !== i) { sel = i; mark(); } },
      },
        el("span.pal-group", {}, r.cmd.group),
        el("span.pal-name", {}, ...highlight(r.cmd.name, r.pos)),
        r.cmd.keys ? el("kbd.pal-keys", {}, r.cmd.keys) : null)));
    }

    function mark() {
      [...list.children].forEach((c, i) => {
        c.classList.toggle("sel", i === sel);
        c.setAttribute("aria-selected", String(i === sel));
      });
      const cur = list.children[sel];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
    }

    input.addEventListener("input", () => { rows = rankCommands(input.value); sel = 0; render(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!rows.length) return;
        sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        mark();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (rows[sel]) pick(rows[sel]);
      }
    });

    rows = rankCommands("");
    render();
    return el("div.dialog.switcher.palette", { role: "dialog", "aria-label": "Command palette" },
      el("div.switcher-top", {}, el("span.pal-prompt", { "aria-hidden": "true" }, ">"), input, el("button.esc", { onclick: close, "aria-label": "Close" }, "Esc")),
      list);
  });
}
