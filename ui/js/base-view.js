// Database view: a `.base` file opened in its tab, shown as a table with one row per matching note (see base.colibri
// for the file format and the conditions). Every pane of the split view has its own view of it.
//
//  - the header sorts (click: that column; shift+click: adds a secondary sort, a second click flips it, a third drops
//    it); right click on a header: sort, move or hide the column; the edge of a header resizes the column;
//  - the filter bar lists the source (folder, tag) and the conditions as chips; "+ Filter" adds one, a click on a chip
//    edits it, its cross removes it; "Columns" picks the columns from the front matter keys seen in the notes;
//  - a click on a cell edits that front matter value in the note (Enter or leaving saves, Esc cancels, Tab goes on to the
//    next cell; a checkbox for true/false, comma separated text for lists, empty removes the field); the note name opens
//    the note (Ctrl+click: in the other pane when the editor is split);
//  - "+ New row" makes a note in the database's folder that already has the front matter the conditions ask for.
// A file can hold several views (tabs above the table): tables and boards. A board (kanban) has one column per value of
// the `group_by` field; a card is a note, dragging it to another column changes that field in its front matter, dragging a
// column header reorders the columns (`columns_order`), and "+" at the bottom of a column makes a note with that value.
// A list valued field (tags) puts a card in every one of its values' columns; dragging then replaces just that value.
// Changes to the columns, sort, filters and widths are written back to the .base file. The table is asked again when
// notes change (search.changed, note.changed, the tree).
import { request, onEvent } from "./backend.js";
import { state, on, setTree, fileTitle } from "./state.js";
import { el, toast } from "./dom.js";
import { icon } from "./icons.js";
import { menuAt, openMenu } from "./menu.js";
import { openFile } from "./tabs.js";
import { flushPath, openMtime } from "./editor.js";
import { doRename } from "./fileops.js";

const OPS = ["=", "!=", "<", "<=", ">", ">=", "contains", "exists", "missing"];
const BUILTINS = ["file.name", "file.folder", "file.path", "file.mtime", "file.tags"];
const LABELS = { "file.name": "Name", "file.folder": "Folder", "file.path": "Path", "file.mtime": "Modified", "file.tags": "All tags" };
const MIN_W = 60;

/** Several views of one file (the two panes) tell each other when one of them saved. */
const bus = new EventTarget();

const labelOf = (key) => LABELS[key] || key;
const widthOf = (t, key) => t.widths[key] || (key === "file.name" ? 240 : key === "file.path" ? 260 : key === "file.mtime" ? 150 : 150);
const isBuiltin = (key) => key.startsWith("file.");

/** "due <= 2026-12-31" -> { key, op, value }, or null. The same reading as base.parse_filter. */
export function parseFilterText(text) {
  const t = text.trim();
  let m = /^(.+?)\s+(exists|missing)$/.exec(t);
  if (m) return { key: m[1].trim(), op: m[2], value: "" };
  m = /^(.+?)\s+contains\s+(.+)$/i.exec(t);
  if (m) return { key: m[1].trim(), op: "contains", value: unquote(m[2].trim()) };
  let best = -1;
  let bestOp = "";
  for (const op of ["!=", ">=", "<=", "=", "<", ">"]) {
    const i = t.indexOf(op);
    if (i < 0) continue;
    if (best < 0 || i < best || (i === best && op.length > bestOp.length)) { best = i; bestOp = op; }
  }
  if (best <= 0) return null;
  return { key: t.slice(0, best).trim(), op: bestOp, value: unquote(t.slice(best + bestOp.length).trim()) };
}

function unquote(s) {
  return s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'"))) ? s.slice(1, -1) : s;
}

export function filterText({ key, op, value }) {
  if (op === "exists" || op === "missing") return `${key} ${op}`;
  const v = value === "" || /\s/.test(value) ? `"${value}"` : value;
  return `${key} ${op} ${v}`;
}

function formatTime(seconds) {
  const d = new Date(seconds * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const kindOf = (v) => (Array.isArray(v) ? "list" : typeof v === "boolean" ? "boolean" : typeof v === "number" ? "number" : "text");

/** One database view inside `container`. Returns { show(path), hide(), destroy() }. */
export function createBaseView(container, { paneIndex = () => state.focus, embed = null } = {}) {
  // `embed` ({ onOpen(e), onSize() }): the view lives inside a note. It shows one view of the file, picked here without
  // changing the file's own active view, and has no menus to add, rename or delete views.
  let localActive = null;
  let path = null;
  let view = null; // the .base file's content: { name?, folder, tag?, filters, columns, sort, widths? }
  let mtime = 0; // of the .base file, as we last read or wrote it
  let data = null; // the last answer of base.query
  let token = 0;
  let saveTimer = null;
  let refreshTimer = null;
  let chain = Promise.resolve();
  let editing = null; // { close } while a cell is being edited
  let moving = 0; // card moves whose write is not done yet
  let stale = false; // a refresh was asked for while editing
  let popover = null;
  let newPath = null; // the row made last: its name is edited in place

  let drag = null; // { kind: "card", path, from } or { kind: "col", value } while something is dragged on a board
  const self = {};
  /** The view on screen: an entry of `views`, or (a file without `views`) the file's own columns, sort and widths. */
  const activeName = () => (embed && localActive ? localActive : view.active_view);
  const tab = () => (view.views && view.views.length ? view.views.find((t) => t.name === activeName()) || view.views[0] : view);
  const isBoard = () => !!view && tab().type === "board";
  const titleEl = el("span.bv-title");
  const countEl = el("span.bv-count");
  const filterBar = el("div.bv-filters");
  const columnsBtn = el("button.bv-btn", { type: "button", "aria-haspopup": "dialog", onclick: (e) => (isBoard() ? openBoardSettings(e.currentTarget) : openColumns(e.currentTarget)) }, el("span.bv-btn-ic"), el("span.bv-btn-label"));
  const openBtn = embed ? el("button.bv-btn.bv-open", { type: "button", title: "Open the database in a tab (Ctrl+click: other pane)", onclick: (e) => embed.onOpen(e) }, el("span", { html: icon("external", 14) }), "Open") : null;
  const head = el("div.bv-head", {}, el("span.bv-ic", { html: icon("table", 16) }), titleEl, countEl, el("span.bv-spacer"), columnsBtn, openBtn);
  const tabsBar = el("div.bv-tabs", { role: "tablist", "aria-label": "Views" });
  const scroll = el("div.bv-scroll");
  const newBtn = el("button.bv-new", { type: "button", onclick: () => newRow() }, el("span", { html: icon("plus", 14, "", 2) }), el("span.bv-new-label", {}, "New row"));
  const hint = el("span.bv-hint");
  const foot = el("div.bv-foot", {}, newBtn, hint);
  const msg = el("div.bv-msg", { hidden: true });
  container.replaceChildren(head, tabsBar, filterBar, scroll, foot, msg);

  // ---- loading and saving the view -----------------------------------------------------------------------

  async function loadView() {
    const mine = path;
    try {
      const res = await request("base.read", { path });
      if (path !== mine) return false;
      view = res.view;
      view.filters = view.filters || [];
      for (const t of view.views && view.views.length ? view.views : [view]) {
        t.sort = t.sort || [];
        t.widths = t.widths || {};
        if (!t.columns || !t.columns.length) t.columns = ["file.name"];
        if (t.type === "board") { t.group_by = t.group_by || ""; t.card_fields = t.card_fields || []; t.columns_order = t.columns_order || []; }
      }
      if (view.views && view.views.length && !view.views.some((t) => t.name === view.active_view)) view.active_view = view.views[0].name;
      if (embed && view.views && view.views.length && !view.views.some((t) => t.name === localActive)) {
        const want = String(embed.view || "").toLowerCase();
        const hit = view.views.find((t) => t.name.toLowerCase() === want);
        localActive = hit ? hit.name : null;
      }
      mtime = res.mtime;
      msg.hidden = true;
      return true;
    } catch (e) {
      if (path !== mine) return false;
      view = null;
      data = null;
      showMessage("Can't open this database. " + e.message);
      return false;
    }
  }

  function showMessage(text) {
    msg.textContent = text;
    msg.hidden = false;
    scroll.replaceChildren();
    filterBar.replaceChildren();
    tabsBar.replaceChildren();
    titleEl.textContent = path ? fileTitle(path) : "";
    countEl.textContent = "";
    newBtn.disabled = true;
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 250);
  }

  /** Writes the view to the file (queued behind a write already running). */
  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const mine = path;
    const what = view;
    if (!mine || !what) return chain;
    chain = chain.then(async () => {
      const res = await request("base.write", { path: mine, view: what, base_mtime: mtime });
      if (path !== mine) return;
      if (res.conflict) {
        // The file changed under us (another program): its content wins, the change made here is dropped.
        toast(`“${fileTitle(mine)}” changed on disk and was reloaded.`, "warn");
        if (await loadView()) { render(); refresh(); }
        return;
      }
      mtime = res.mtime;
      bus.dispatchEvent(new CustomEvent("saved", { detail: { path: mine, from: self } }));
    }).catch((e) => toast("Could not save the database: " + e.message));
    return chain;
  }

  const onSaved = (e) => {
    if (e.detail.from === self || e.detail.path !== path || !path) return;
    loadView().then((ok) => { if (ok) { render(); refresh(); } });
  };
  bus.addEventListener("saved", onSaved);

  function changed() {
    saveSoon();
    render();
    refresh();
  }

  /** What base.query and base.new_row get: the shared source and the columns and sort of the view on screen. */
  function queryView() {
    const t = tab();
    const q = { name: view.name, folder: view.folder, tag: view.tag, filters: view.filters, sort: t.sort };
    if (t.type === "board") {
      q.columns = ["file.name", ...(t.group_by ? [t.group_by] : []), ...t.card_fields].filter((c, i, a) => a.indexOf(c) === i);
    } else {
      q.columns = t.columns;
    }
    return q;
  }

  // ---- asking for the rows ---------------------------------------------------------------------------------

  function refreshSoon() {
    if (!path || container.hidden) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 120);
  }

  async function refresh() {
    if (!path || !view) return;
    if (editing) { stale = true; return; }
    const mine = ++token;
    let res;
    try {
      res = await request("base.query", { view: queryView() });
    } catch (e) {
      if (mine !== token) return;
      toast("Could not read the notes: " + e.message);
      return;
    }
    if (mine !== token || editing) { if (editing) stale = true; return; }
    // A card move in flight: this answer may predate its write and would put the card back; moveCard refreshes when done.
    if (moving > 0) return;
    data = res;
    render();
  }

  // ---- drawing ---------------------------------------------------------------------------------------------

  function render() {
    if (!view) return;
    const top = scroll.scrollTop;
    const left = scroll.scrollLeft;
    titleEl.textContent = view.name || fileTitle(path);
    newBtn.disabled = false;
    newBtn.querySelector(".bv-new-label").textContent = isBoard() ? "New card" : "New row";
    const board = isBoard();
    container.classList.toggle("is-board", board);
    columnsBtn.querySelector(".bv-btn-ic").innerHTML = icon(board ? "settings" : "columns", 14);
    columnsBtn.querySelector(".bv-btn-label").textContent = board ? "Board" : "Columns";
    countEl.textContent = data ? `${data.total} note${data.total === 1 ? "" : "s"}${data.truncated ? " (first " + data.rows.length + ")" : ""}` : "";
    renderTabs();
    renderFilters();
    if (isBoard()) renderBoard(); else renderTable();
    hint.textContent = data && data.problems && data.problems.length ? data.problems.join(" · ") : "";
    scroll.scrollTop = top;
    scroll.scrollLeft = left;
    if (embed && embed.onSize) embed.onSize();
  }

  function renderFilters() {
    const chips = [];
    if (view.folder) chips.push(chip("Folder", view.folder, () => { view.folder = ""; changed(); }, (a) => openFilter(a, { kind: "folder", value: view.folder })));
    if (view.tag) chips.push(chip("Tag", "#" + view.tag, () => { view.tag = ""; changed(); }, (a) => openFilter(a, { kind: "tag", value: view.tag })));
    view.filters.forEach((text, i) => {
      chips.push(chip("", text, () => { view.filters.splice(i, 1); changed(); }, (a) => openFilter(a, { kind: "field", index: i, ...(parseFilterText(text) || { key: text, op: "=", value: "" }) })));
    });
    filterBar.replaceChildren(
      el("button.bv-btn.bv-addfilter", { type: "button", "aria-haspopup": "dialog", onclick: (e) => openFilter(e.currentTarget, { kind: "field" }) }, el("span", { html: icon("filter", 14) }), "Filter"),
      ...chips);
  }

  function chip(label, text, remove, edit) {
    const b = el("button.bv-chip-text", { type: "button", title: "Edit this condition", onclick: (e) => edit(e.currentTarget.parentNode) }, label ? el("span.bv-chip-k", {}, label) : null, text);
    return el("span.bv-chip", { "data-filter": text }, b, el("button.bv-chip-x", { type: "button", "aria-label": "Remove " + text, title: "Remove", onclick: remove, html: icon("close", 10, "", 2.2) }));
  }

  function columnKind(key) {
    if (key.toLowerCase() === "tags" || key === "file.tags") return "list";
    const kinds = new Set();
    for (const r of data ? data.rows : []) if (r.values[key] !== undefined) kinds.add(kindOf(r.values[key]));
    return kinds.size === 1 ? [...kinds][0] : "text";
  }

  function renderTable() {
    const cols = tab().columns;
    const rows = data ? data.rows : [];
    const total = cols.reduce((n, c) => n + widthOf(tab(), c), 0);
    const colgroup = el("colgroup", {}, ...cols.map((c) => el("col", { style: `width:${widthOf(tab(), c)}px` })));
    const tr = el("tr", {}, ...cols.map((c, i) => headerCell(c, i)));
    const body = rows.map((r) => el("tr", { "data-path": r.path }, ...cols.map((c) => cell(r, c))));
    const table = el("table.bv-table", { style: `width:${total}px`, role: "grid", "aria-label": view.name || fileTitle(path) }, colgroup, el("thead", {}, tr), el("tbody", {}, ...body));
    const parts = [table];
    if (data && !rows.length) parts.push(el("div.bv-empty", {}, view.filters.length || view.tag ? "No notes match these conditions." : "No notes here yet. Use New row to add one."));
    scroll.replaceChildren(...parts);
  }

  function headerCell(col, i) {
    const at = tab().sort.findIndex((s) => s.key === col);
    const dir = at >= 0 ? tab().sort[at].dir : null;
    const grip = el("span.bv-grip", { title: "Drag to resize" });
    grip.addEventListener("pointerdown", (e) => startResize(e, col, grip.parentNode));
    grip.addEventListener("click", (e) => e.stopPropagation());
    const th = el("th", { scope: "col", "data-col": col, "aria-sort": dir ? (dir === "asc" ? "ascending" : "descending") : "none" },
      el("button.bv-th", { type: "button", title: "Sort (Shift+click adds a second sort, right click for more)", onclick: (e) => sortBy(col, e.shiftKey) },
        el("span.bv-th-label", {}, labelOf(col)),
        dir ? el("span.bv-sort", { "data-dir": dir }, tab().sort.length > 1 ? el("span.bv-sort-n", {}, String(at + 1)) : null, el("span", { html: icon("arrow-up", 11, "", 2.2) })) : null),
      grip);
    th.addEventListener("contextmenu", (e) => headerMenu(e, col, i));
    return th;
  }

  function cell(row, col) {
    const v = row.values[col];
    const td = el("td", { "data-col": col, tabindex: "0" });
    if (col === "file.name") {
      if (newPath === row.path) { td.append(nameInput(row, td)); return td; }
      td.append(el("a.bv-link", { href: "#", title: row.path + " (Ctrl+click: other pane)", onclick: (e) => { e.preventDefault(); openNote(row.path, e); } }, row.name));
      td.classList.add("bv-name");
      return td;
    }
    if (isBuiltin(col)) {
      td.classList.add("bv-ro");
      if (col === "file.mtime") td.textContent = v === undefined ? "" : formatTime(v);
      else if (col === "file.tags") td.append(pills(v || []));
      else td.textContent = v === undefined ? "" : String(v);
      return td;
    }
    fill(td, row, col, v);
    td.addEventListener("click", (e) => { if (e.target.closest("input[type=checkbox]")) return; startEdit(td, row, col); });
    td.addEventListener("keydown", (e) => { if (e.target === td && (e.key === "Enter" || e.key === "F2")) { e.preventDefault(); startEdit(td, row, col); } });
    return td;
  }

  function pills(list) {
    return el("span.bv-pills", {}, ...list.map((t) => el("span.bv-pill", {}, String(t))));
  }

  /** The display of a front matter value in its cell. */
  function fill(td, row, col, v) {
    td.classList.remove("bv-empty-cell", "bv-num");
    if (v === undefined || v === null) { td.classList.add("bv-empty-cell"); td.replaceChildren(); return; }
    if (typeof v === "boolean") {
      const box = el("input.bv-check", { type: "checkbox", "aria-label": labelOf(col) + " of " + row.name });
      box.checked = v;
      box.addEventListener("change", () => commit(row, col, box.checked, v));
      td.replaceChildren(box);
      return;
    }
    if (Array.isArray(v)) { td.replaceChildren(pills(v)); return; }
    if (typeof v === "number") td.classList.add("bv-num");
    td.textContent = String(v);
  }

  // ---- opening notes -----------------------------------------------------------------------------------------

  function openNote(p, e) {
    const mine = paneIndex();
    if ((e.ctrlKey || e.metaKey) && state.split) openFile(p, 1 - mine);
    else openFile(p, mine);
  }

  // ---- editing a cell ------------------------------------------------------------------------------------------

  function startEdit(td, row, col) {
    if (editing) return;
    const old = row.values[col];
    const kind = old !== undefined ? kindOf(old) : columnKind(col);
    if (kind === "boolean") {
      // A true/false cell: a click anywhere in it flips it (a missing value becomes true).
      commit(row, col, old !== true, old);
      return;
    }
    const input = el("input.bv-edit", { type: "text", "aria-label": labelOf(col) + " of " + row.name, spellcheck: "false", autocomplete: "off" });
    input.value = old === undefined ? "" : Array.isArray(old) ? old.join(", ") : String(old);
    let done = false;
    const finish = (save, next) => {
      if (done) return;
      done = true;
      editing = null;
      if (save) {
        const value = parseInput(input.value, kind);
        if (!same(value, old)) commit(row, col, value, old);
        else { fill(td, row, col, old); }
      } else {
        fill(td, row, col, old);
      }
      if (stale) { stale = false; refresh(); }
      if (next) { const nt = nextCell(td, next); if (nt) nt.click(); }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); td.focus(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); td.focus(); }
      else if (e.key === "Tab") { e.preventDefault(); finish(true, e.shiftKey ? -1 : 1); }
    });
    input.addEventListener("blur", () => finish(true));
    td.classList.add("editing");
    td.replaceChildren(input);
    editing = { close: () => finish(false) };
    input.focus();
    input.select();
  }

  function nextCell(td, step) {
    const tds = [...scroll.querySelectorAll("td:not(.bv-ro):not(.bv-name)")].filter((t) => !t.querySelector(".bv-check"));
    const i = tds.indexOf(td);
    return i < 0 ? null : tds[i + step] || null;
  }

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /** What the typed text means for a column of this kind (`undefined`: the field goes). */
  function parseInput(text, kind) {
    const t = text.trim();
    if (t === "") return undefined;
    if (kind === "list") return t.split(",").map((s) => s.trim()).filter(Boolean);
    if (kind === "number" && /^[-+]?\d+(\.\d+)?$/.test(t)) return Number(t);
    if (kind === "boolean" && /^(true|false)$/i.test(t)) return t.toLowerCase() === "true";
    return t;
  }

  /** Writes one field of a note's front matter (through the note's open editor first, so nothing is lost). */
  async function commit(row, col, value, old) {
    const td = [...scroll.querySelectorAll("tr")].find((r) => r.dataset.path === row.path)?.querySelector(`td[data-col="${CSS.escape(col)}"]`);
    // Show the new value at once; the table is asked again afterwards.
    if (value === undefined) delete row.values[col]; else row.values[col] = value;
    if (td) fill(td, row, col, value);
    try {
      await flushPath(row.path);
      const base = openMtime(row.path) ?? row.mtime;
      const res = value === undefined
        ? await request("note.remove_field", { path: row.path, key: col, base_mtime: base })
        : await request("note.set_field", { path: row.path, key: col, value, base_mtime: base });
      if (res.conflict) {
        toast(`“${row.name}” changed on disk. The table shows what it holds now; edit the value again.`, "warn");
      } else {
        row.mtime = res.mtime;
      }
    } catch (e) {
      toast(`Could not change “${row.name}”: ${e.message}`);
      if (old === undefined) delete row.values[col]; else row.values[col] = old;
    }
    refresh();
  }

  // ---- the name of a new row ---------------------------------------------------------------------------------------

  function nameInput(row, td) {
    const input = el("input.bv-edit", { type: "text", "aria-label": "Name of the new note", spellcheck: "false", autocomplete: "off" });
    input.value = row.name;
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      newPath = null;
      editing = null;
      const name = input.value.trim();
      if (save && name && name !== row.name) {
        try { await doRename(row.path, name); } catch (e) { toast("Could not rename: " + e.message); }
      }
      if (stale) stale = false;
      refresh();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    editing = { close: () => finish(false) };
    setTimeout(() => { if (input.isConnected) { input.focus(); input.select(); } }, 0);
    return input;
  }

  async function newRow(fields) {
    if (!view) return;
    try {
      const res = await request("base.new_row", { view: queryView(), fields });
      setTree(res.tree);
      newPath = res.path;
      editing = null;
      stale = false;
      data = null;
      await refresh();
      const tr = [...scroll.querySelectorAll("tr, .bv-card")].find((r) => r.dataset.path === res.path);
      if (tr) tr.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch (e) {
      newPath = null;
      toast("Could not add a row: " + e.message);
    }
  }

  // ---- the view tabs ------------------------------------------------------------------------------------------------

  const tabList = () => (view.views && view.views.length ? view.views : [{ name: "Table", type: "table" }]);

  function renderTabs() {
    const cur = tab();
    const list = tabList();
    tabsBar.replaceChildren(
      ...list.map((t) => {
        const active = view.views && view.views.length ? t === cur : true;
        const b = el("button.bv-tab", { type: "button", role: "tab", "aria-selected": String(active), "data-view": t.name, title: embed ? t.name : "Right click to rename or delete", onclick: () => switchTo(t.name) },
          el("span", { html: icon(t.type === "board" ? "board" : "table", 13) }), el("span.bv-tab-name", {}, t.name));
        if (!embed) b.addEventListener("contextmenu", (e) => tabMenu(e, t));
        return b;
      }),
      ...(embed ? [] : [el("button.bv-tab-add", { type: "button", title: "Add a view", "aria-label": "Add a view", "aria-haspopup": "menu", onclick: (e) => addMenu(e.currentTarget), html: icon("plus", 14, "", 2) })]));
  }

  /** The file's own columns, sort and widths become its first view (the `views` form is written only from now on). */
  function toViews() {
    if (view.views && view.views.length) return;
    const t = { name: "Table", type: "table", columns: view.columns, sort: view.sort, widths: view.widths };
    delete view.columns;
    delete view.sort;
    delete view.widths;
    view.views = [t];
    view.active_view = t.name;
  }

  function uniqueName(base) {
    const names = tabList().map((t) => t.name);
    if (!names.includes(base)) return base;
    for (let i = 2; ; i++) if (!names.includes(`${base} ${i}`)) return `${base} ${i}`;
  }

  function switchTo(name) {
    if (!view.views || !view.views.length || activeName() === name) return;
    closePopover();
    if (embed) localActive = name; else { view.active_view = name; saveSoon(); }
    render();
    refresh();
  }

  function addMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    openMenu(r.left, r.bottom + 2, [
      { label: "Table", run: () => addView("table") },
      { label: "Board", run: () => addView("board") },
    ], { label: "Add a view" });
  }

  function scalarKeys() {
    return allKeys().filter((k) => !isBuiltin(k));
  }

  function addView(type) {
    toViews();
    const keys = scalarKeys();
    const t = { name: uniqueName(type === "board" ? "Board" : "Table"), type, columns: ["file.name"], sort: [], widths: {} };
    if (type === "board") {
      const pick = ["status", "stage", "state", "category", "type"].find((k) => keys.includes(k)) || keys[0] || "";
      t.group_by = pick;
      t.card_fields = keys.filter((k) => k !== pick).slice(0, 2);
      t.columns_order = [];
      delete t.columns;
      delete t.widths;
    } else {
      t.columns = ["file.name", ...keys.slice(0, 4)];
    }
    view.views.push(t);
    view.active_view = t.name;
    closePopover();
    changed();
  }

  function tabMenu(e, t) {
    const list = tabList();
    menuAt(e, [
      { label: "Rename…", run: () => renameTab(t) },
      { label: "Delete view", danger: true, disabled: list.length < 2, run: () => deleteTab(t) },
    ], { label: "View menu" });
  }

  function deleteTab(t) {
    if (!view.views || view.views.length < 2) return;
    const i = view.views.indexOf(t);
    view.views.splice(i, 1);
    if (view.active_view === t.name) view.active_view = view.views[Math.max(0, i - 1)].name;
    closePopover();
    changed();
  }

  function renameTab(t) {
    const b = [...tabsBar.querySelectorAll(".bv-tab")].find((x) => x.dataset.view === t.name);
    if (!b) return;
    const input = el("input.bv-tab-edit", { type: "text", "aria-label": "View name", spellcheck: "false", autocomplete: "off", value: t.name });
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name && name !== t.name && !tabList().some((x) => x !== t && x.name === name)) {
        toViews();
        const target = view.views[0] && !view.views.includes(t) ? view.views[0] : t;
        if (view.active_view === target.name) view.active_view = name;
        target.name = name;
        changed();
      } else {
        renderTabs();
      }
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
    });
    input.addEventListener("blur", () => finish(true));
    b.replaceWith(input);
    input.focus();
    input.select();
  }

  // ---- the board ------------------------------------------------------------------------------------------------------

  /** The cards of a board by column: { cols: [{ text, raw, rows }], none: [rows] }. A list value puts a note in each of its columns. */
  function boardGroups() {
    const t = tab();
    const g = t.group_by;
    const map = new Map();
    const none = [];
    for (const r of data.rows) {
      const v = r.values[g];
      const vals = Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v];
      if (!vals.length) { none.push(r); continue; }
      for (const x of vals) {
        const k = String(x);
        if (!map.has(k)) map.set(k, { text: k, raw: x, rows: [] });
        const col = map.get(k);
        if (!col.rows.includes(r)) col.rows.push(r);
      }
    }
    const cols = [];
    for (const k of t.columns_order) {
      if (map.has(k)) { cols.push(map.get(k)); map.delete(k); }
      else if (!cols.some((c) => c.text === k)) cols.push({ text: k, raw: coerceText(k), rows: [] });
    }
    const rest = [...map.values()].sort((a, b) => (a.text.toLowerCase() < b.text.toLowerCase() ? -1 : a.text.toLowerCase() > b.text.toLowerCase() ? 1 : 0));
    return { cols: [...cols, ...rest], none };
  }

  /** The value a column named `text` stands for, in the type the field has in the notes. */
  function coerceText(text) {
    const kind = columnKind(tab().group_by);
    if (kind === "number" && /^[-+]?\d+(\.\d+)?$/.test(text.trim())) return Number(text);
    if (kind === "boolean" && /^(true|false)$/i.test(text.trim())) return text.trim().toLowerCase() === "true";
    return text;
  }

  function renderBoard() {
    const t = tab();
    if (!t.group_by) {
      scroll.replaceChildren(el("div.bv-empty", {}, "Choose the field to group the cards by in the Board settings."));
      return;
    }
    if (!data) { scroll.replaceChildren(); return; }
    const { cols, none } = boardGroups();
    const board = el("div.bv-board", { role: "list", "aria-label": view.name || fileTitle(path) },
      ...cols.map((c) => column(c)), column({ text: "", raw: null, rows: none }, true));
    scroll.replaceChildren(board);
  }

  function column(c, isNone) {
    const title = isNone ? "No value" : c.text;
    const head = el("div.bv-col-head", { draggable: isNone ? null : "true", "data-value": isNone ? null : c.text, title: isNone ? null : "Drag to move this column" },
      el("span.bv-col-title", {}, title), el("span.bv-col-count", {}, String(c.rows.length)));
    const body = el("div.bv-cards", {}, ...c.rows.map((r) => card(r, isNone ? null : c.text)));
    const add = el("button.bv-card-add", { type: "button", "aria-label": `Add a note to ${title}`, onclick: () => newRow(presetFor(isNone ? null : c)) }, el("span", { html: icon("plus", 13, "", 2) }), "New");
    const col = el("section.bv-column" + (isNone ? ".bv-none" : ""), { role: "listitem", "data-value": isNone ? null : c.text, "data-none": isNone ? "1" : null, "aria-label": title }, head, body, add);
    if (!isNone) {
      head.addEventListener("dragstart", (e) => {
        drag = { kind: "col", value: c.text };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", c.text);
        requestAnimationFrame(() => col.classList.add("dragging"));
      });
      head.addEventListener("dragend", endDrag);
    }
    col.addEventListener("dragover", (e) => {
      if (!drag) return;
      if (drag.kind === "col") {
        if (isNone || drag.value === c.text) return;
        e.preventDefault();
        const r = col.getBoundingClientRect();
        const after = e.clientX > r.left + r.width / 2;
        col.classList.toggle("drop-before", !after);
        col.classList.toggle("drop-after", after);
      } else if (!isBuiltin(tab().group_by)) {
        e.preventDefault();
        col.classList.add("over");
      }
    });
    col.addEventListener("dragleave", (e) => {
      if (!col.contains(e.relatedTarget)) col.classList.remove("over", "drop-before", "drop-after");
    });
    col.addEventListener("drop", (e) => {
      if (!drag) return;
      e.preventDefault();
      const d = drag;
      const after = col.classList.contains("drop-after");
      endDrag();
      if (d.kind === "col") reorderColumn(d.value, c.text, after);
      else moveCard(d.path, d.from, isNone ? null : c);
    });
    return col;
  }

  function endDrag() {
    drag = null;
    for (const n of scroll.querySelectorAll(".dragging, .over, .drop-before, .drop-after")) n.classList.remove("dragging", "over", "drop-before", "drop-after");
  }

  function card(row, from) {
    const t = tab();
    const isNew = newPath === row.path;
    const chips = t.card_fields.filter((f) => f !== "file.name").map((f) => fieldChip(f, row.values[f])).filter(Boolean);
    const movable = !isNew && !isBuiltin(t.group_by);
    const name = isNew
      ? nameInput(row)
      : el("a.bv-link.bv-card-name", { role: "link", tabindex: "0", title: row.path + " (Ctrl+click: other pane)", onclick: (e) => openNote(row.path, e), onkeydown: (e) => { if (e.key === "Enter") openNote(row.path, e); } }, row.name);
    const c = el("div.bv-card", { "data-path": row.path, draggable: movable ? "true" : null }, name, chips.length ? el("div.bv-chips", {}, ...chips) : null);
    c.addEventListener("dragstart", (e) => {
      drag = { kind: "card", path: row.path, from };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", row.path);
      requestAnimationFrame(() => c.classList.add("dragging"));
    });
    c.addEventListener("dragend", endDrag);
    return c;
  }

  function fieldChip(f, v) {
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || v === false) return null;
    if (v === true) return el("span.bv-fchip.bv-fbool", { title: labelOf(f) }, el("span", { html: icon("check", 11, "", 2.4) }), labelOf(f));
    if (Array.isArray(v)) return el("span.bv-fchip", { title: labelOf(f) }, ...v.map((x) => el("span.bv-pill", {}, String(x))));
    const text = f === "file.mtime" ? formatTime(v) : String(v);
    return el("span.bv-fchip", { title: labelOf(f) }, el("span.bv-fk", {}, labelOf(f) + ":"), text);
  }

  /** The front matter a new card gets: the group field set to the column's value. */
  function presetFor(c) {
    const g = tab().group_by;
    if (!c || !g || isBuiltin(g)) return undefined;
    return { [g]: columnKind(g) === "list" ? [c.raw] : c.raw };
  }

  function reorderColumn(value, target, after) {
    const t = tab();
    const order = boardGroups().cols.map((c) => c.text).filter((x) => x !== value);
    const at = order.indexOf(target);
    if (at < 0) return;
    order.splice(after ? at + 1 : at, 0, value);
    if (JSON.stringify(order) === JSON.stringify(boardGroups().cols.map((c) => c.text))) return;
    t.columns_order = order;
    saveSoon();
    render();
  }

  /** Moves a card: the group field of the note becomes the column's value (a list field: that one value is replaced). */
  async function moveCard(p, fromText, toCol) {
    const t = tab();
    const g = t.group_by;
    const toText = toCol ? toCol.text : null;
    if (!g || fromText === toText) return;
    const row = data && data.rows.find((r) => r.path === p);
    if (!row) return;
    const old = row.values[g];
    const isList = Array.isArray(old) || columnKind(g) === "list";
    let next;
    if (isList) {
      const items = Array.isArray(old) ? [...old] : [];
      const i = fromText === null ? -1 : items.findIndex((x) => String(x) === fromText);
      if (toText !== null && items.some((x) => String(x) === toText)) { if (i >= 0) items.splice(i, 1); }
      else if (i >= 0) { if (toText === null) items.splice(i, 1); else items[i] = toCol.raw; }
      else if (toText !== null) items.push(toCol.raw);
      next = items.length ? items : undefined;
    } else {
      next = toCol ? toCol.raw : undefined;
    }
    if (next === undefined) delete row.values[g]; else row.values[g] = next;
    moving++;
    render();
    const undo = () => { if (old === undefined) delete row.values[g]; else row.values[g] = old; render(); };
    try {
      await flushPath(row.path);
      const base = openMtime(row.path) ?? row.mtime;
      const res = next === undefined
        ? await request("note.remove_field", { path: row.path, key: g, base_mtime: base })
        : await request("note.set_field", { path: row.path, key: g, value: next, base_mtime: base });
      if (res.conflict) {
        undo();
        toast(`“${row.name}” changed on disk. The board shows what it holds now; move the card again.`, "warn");
      } else {
        row.mtime = res.mtime;
      }
    } catch (e) {
      undo();
      toast(`Could not move “${row.name}”: ${e.message}`);
    }
    moving--;
    refresh();
  }

  /** The "Board" panel: the field to group by, the fields shown on a card and how the cards are sorted. */
  function openBoardSettings(anchor) {
    openPopover(anchor, "Board settings", () => {
      const t = tab();
      const keys = scalarKeys();
      if (t.group_by && !keys.includes(t.group_by)) keys.push(t.group_by);
      const groupSel = el("select.bv-in", { "aria-label": "Group by" }, el("option", { value: "" }, "(choose a field)"), ...keys.map((k) => el("option", { value: k }, k)));
      groupSel.value = t.group_by;
      groupSel.addEventListener("change", () => { t.group_by = groupSel.value; t.columns_order = []; changed(); draw(); });
      const sortKeys = ["file.name", "file.mtime", ...keys];
      const sortSel = el("select.bv-in", { "aria-label": "Sort cards by" }, el("option", { value: "" }, "(none)"), ...sortKeys.map((k) => el("option", { value: k }, labelOf(k))));
      const dirSel = el("select.bv-in", { "aria-label": "Sort direction" }, el("option", { value: "asc" }, "ascending"), el("option", { value: "desc" }, "descending"));
      sortSel.value = t.sort[0] ? t.sort[0].key : "";
      dirSel.value = t.sort[0] ? t.sort[0].dir : "asc";
      const sortChanged = () => { t.sort = sortSel.value ? [{ key: sortSel.value, dir: dirSel.value }] : []; changed(); };
      sortSel.addEventListener("change", sortChanged);
      dirSel.addEventListener("change", sortChanged);
      const list = el("div.bv-cols");
      function draw() {
        const fields = [...new Set([...keys, "file.tags", "file.mtime"])].filter((k) => k !== t.group_by);
        list.replaceChildren(...fields.map((k) => {
          const box = el("input", { type: "checkbox", "data-key": k });
          box.checked = t.card_fields.includes(k);
          box.addEventListener("change", () => {
            if (box.checked) t.card_fields.push(k); else t.card_fields = t.card_fields.filter((x) => x !== k);
            changed();
          });
          return el("label.bv-col", {}, box, el("span.bv-col-name", {}, labelOf(k)), isBuiltin(k) ? el("span.bv-col-tag", {}, "built-in") : null);
        }));
      }
      draw();
      return el("div.bv-pop-body", {},
        el("label.bv-lab", {}, "Group by", groupSel),
        el("label.bv-lab", {}, "Sort cards", el("div.bv-pop-row", {}, sortSel, dirSel)),
        el("div.bv-lab", {}, "Fields on the cards"), list);
    });
  }

  // ---- sorting, moving and hiding columns --------------------------------------------------------------------------

  function sortBy(col, additive) {
    const i = tab().sort.findIndex((s) => s.key === col);
    if (additive) {
      if (i < 0) tab().sort.push({ key: col, dir: "asc" });
      else if (tab().sort[i].dir === "asc") tab().sort[i].dir = "desc";
      else tab().sort.splice(i, 1);
    } else if (i >= 0 && tab().sort.length === 1) {
      if (tab().sort[0].dir === "asc") tab().sort[0].dir = "desc";
      else tab().sort = [];
    } else {
      tab().sort = [{ key: col, dir: "asc" }];
    }
    changed();
  }

  function headerMenu(e, col, i) {
    const cols = tab().columns;
    menuAt(e, [
      { label: "Sort ascending", run: () => { tab().sort = [{ key: col, dir: "asc" }]; changed(); } },
      { label: "Sort descending", run: () => { tab().sort = [{ key: col, dir: "desc" }]; changed(); } },
      { label: "Add as second sort", disabled: !tab().sort.length || tab().sort.some((s) => s.key === col), run: () => { tab().sort.push({ key: col, dir: "asc" }); changed(); } },
      { label: "Remove sorting", disabled: !tab().sort.length, run: () => { tab().sort = []; changed(); } },
      { sep: true },
      { label: "Move left", disabled: i === 0, run: () => { [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; changed(); } },
      { label: "Move right", disabled: i === cols.length - 1, run: () => { [cols[i + 1], cols[i]] = [cols[i], cols[i + 1]]; changed(); } },
      { label: "Hide column", disabled: cols.length < 2, run: () => { hideColumn(col); changed(); } },
    ], { label: "Column menu" });
  }

  function hideColumn(col) {
    tab().columns = tab().columns.filter((c) => c !== col);
    delete tab().widths[col];
  }

  function startResize(e, col, th) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const start = widthOf(tab(), col);
    const colEl = scroll.querySelectorAll("col")[tab().columns.indexOf(col)];
    const table = scroll.querySelector("table");
    const move = (ev) => {
      const w = Math.max(MIN_W, Math.round(start + ev.clientX - startX));
      tab().widths[col] = w;
      if (colEl) colEl.style.width = w + "px";
      if (table) table.style.width = tab().columns.reduce((n, c) => n + widthOf(tab(), c), 0) + "px";
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", end);
      saveSoon();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  }

  // ---- popovers: the filter and the column picker --------------------------------------------------------------------

  function closePopover() {
    if (popover) popover.close();
  }

  /** A small panel under `anchor`; it closes on an outside click or Esc. `build(close)` returns its content. */
  function openPopover(anchor, label, build) {
    closePopover();
    const box = el("div.bv-pop", { role: "dialog", "aria-label": label });
    const onDown = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } };
    function close() {
      if (!popover || popover.box !== box) return;
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      box.remove();
      popover = null;
    }
    box.append(build(close));
    document.getElementById("app").append(box);
    const a = anchor.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.style.left = Math.max(4, Math.min(a.left, window.innerWidth - b.width - 4)) + "px";
    box.style.top = Math.min(a.bottom + 4, Math.max(4, window.innerHeight - b.height - 4)) + "px";
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    popover = { box, close };
    const auto = box.querySelector("[data-autofocus]");
    if (auto) auto.focus();
  }

  function allKeys() {
    const out = [...(data ? data.keys : [])];
    for (const c of tab().columns || []) if (!isBuiltin(c) && !out.includes(c)) out.push(c);
    return out;
  }

  function folderNames() {
    return [...state.files.values()].filter((n) => n.kind === "folder").map((n) => n.path).sort();
  }

  /** The "+ Filter" panel: a condition on a field, the folder or the tag. `init` fills it to edit what is there. */
  function openFilter(anchor, init) {
    openPopover(anchor, "Filter", (close) => {
      let kind = init.kind;
      const kindSel = el("select.bv-in", { "aria-label": "What to filter" },
        el("option", { value: "field" }, "Field"), el("option", { value: "folder" }, "Folder"), el("option", { value: "tag" }, "Tag"));
      kindSel.value = kind;
      const keyIn = el("input.bv-in", { type: "text", placeholder: "field", "aria-label": "Field", list: "bv-keys", spellcheck: "false", autocomplete: "off", value: init.key || "" });
      const keyList = el("datalist", { id: "bv-keys" }, ...[...BUILTINS, ...allKeys()].map((k) => el("option", { value: k })));
      const opSel = el("select.bv-in", { "aria-label": "Comparison" }, ...OPS.map((o) => el("option", { value: o }, o)));
      opSel.value = init.op || "=";
      const valIn = el("input.bv-in", { type: "text", placeholder: "value", "aria-label": "Value", spellcheck: "false", autocomplete: "off", value: init.value || "" });
      const folderList = el("datalist", { id: "bv-folders" }, ...folderNames().map((f) => el("option", { value: f })));
      const err = el("div.bv-pop-err", { hidden: true });
      const fieldRow = el("div.bv-pop-row", {}, keyIn, opSel);
      const sync = () => {
        kind = kindSel.value;
        fieldRow.hidden = kind !== "field";
        const noValue = kind === "field" && (opSel.value === "exists" || opSel.value === "missing");
        valIn.hidden = noValue;
        if (kind === "folder") valIn.setAttribute("list", "bv-folders"); else valIn.removeAttribute("list");
        valIn.placeholder = kind === "folder" ? "folder, e.g. Projects" : kind === "tag" ? "tag, e.g. project" : "value";
      };
      kindSel.addEventListener("change", () => { valIn.value = kindSel.value === init.kind ? init.value || "" : ""; sync(); (kindSel.value === "field" ? keyIn : valIn).focus(); });
      opSel.addEventListener("change", sync);
      const apply = () => {
        const value = valIn.value.trim();
        if (kind === "folder") view.folder = value.replace(/^\/+|\/+$/g, "");
        else if (kind === "tag") view.tag = value.replace(/^#/, "");
        else {
          const key = keyIn.value.trim();
          const op = opSel.value;
          if (!key) { err.textContent = "Say which field."; err.hidden = false; keyIn.focus(); return; }
          if (op !== "exists" && op !== "missing" && !value) { err.textContent = "Give a value to compare with."; err.hidden = false; valIn.focus(); return; }
          const text = filterText({ key, op, value });
          if (init.index !== undefined) view.filters[init.index] = text;
          else view.filters.push(text);
        }
        close();
        changed();
      };
      const onEnter = (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } };
      for (const x of [keyIn, valIn]) x.addEventListener("keydown", onEnter);
      const box = el("div.bv-pop-body", {}, kindSel, fieldRow, valIn, keyList, folderList, err,
        el("div.bv-pop-actions", {},
          el("button.bv-btn", { type: "button", onclick: close }, "Cancel"),
          el("button.bv-btn.bv-primary", { type: "button", onclick: apply }, init.index !== undefined || (init.kind !== "field" && init.value) ? "Save" : "Add")));
      sync();
      (kind === "field" ? keyIn : valIn).setAttribute("data-autofocus", "1");
      return box;
    });
  }

  /** The column picker: every built-in and every front matter key seen in the matching notes. */
  function openColumns(anchor) {
    openPopover(anchor, "Columns", () => {
      const list = el("div.bv-cols");
      const filter = el("input.bv-in", { type: "search", placeholder: "Find a field", "aria-label": "Find a field", "data-autofocus": "1", spellcheck: "false", autocomplete: "off" });
      const draw = () => {
        const q = filter.value.trim().toLowerCase();
        const keys = [...new Set([...BUILTINS, ...allKeys()])].filter((k) => !q || k.toLowerCase().includes(q) || labelOf(k).toLowerCase().includes(q));
        list.replaceChildren(...keys.map((k) => {
          const on_ = tab().columns.includes(k);
          const box = el("input", { type: "checkbox", "data-key": k });
          box.checked = on_;
          const row = el("label.bv-col", {}, box, el("span.bv-col-name", {}, labelOf(k)), isBuiltin(k) ? el("span.bv-col-tag", {}, "built-in") : null);
          box.addEventListener("change", () => {
            if (box.checked) tab().columns.push(k);
            else if (tab().columns.length > 1) hideColumn(k);
            else { box.checked = true; return; }
            changed();
          });
          return row;
        }));
        if (!keys.length) list.replaceChildren(el("div.bv-pop-empty", {}, "No such field."));
      };
      filter.addEventListener("input", draw);
      draw();
      return el("div.bv-pop-body", {}, filter, list);
    });
  }

  // ---- the events that make the table ask again ------------------------------------------------------------------------

  const offs = [
    onEvent("search.changed", refreshSoon),
    onEvent("note.changed", (d) => {
      if (!path || container.hidden) return;
      if (d.path === path) {
        if (d.mtime !== mtime) loadView().then((ok) => { if (ok) { render(); refresh(); } });
        return;
      }
      refreshSoon();
    }),
    on("tree", refreshSoon),
  ];

  // ---- the part editor.js uses -----------------------------------------------------------------------------------------

  /** Shows the database `rel`. Asking again for the one on screen only refreshes it. */
  async function showBase(rel) {
    if (path !== rel) {
      path = rel;
      view = null;
      data = null;
      newPath = null;
      editing = null;
      closePopover();
      scroll.replaceChildren();
      filterBar.replaceChildren();
      titleEl.textContent = fileTitle(rel);
      countEl.textContent = "";
      const mine = rel;
      if (!(await loadView()) || path !== mine) return;
      render();
    }
    refresh();
  }

  function hideBase() {
    closePopover();
    if (saveTimer) save();
    path = null;
    view = null;
    data = null;
    editing = null;
    clearTimeout(refreshTimer);
    token++;
  }

  function destroy() {
    hideBase();
    bus.removeEventListener("saved", onSaved);
    for (const off of offs) off();
  }

  Object.assign(self, { show: showBase, hide: hideBase, destroy });
  return self;
}
