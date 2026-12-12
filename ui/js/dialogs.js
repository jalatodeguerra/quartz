// Small dialogs for file operations: rename, confirm and the move-to folder picker.
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { openModal } from "./modal.js";
import { folderList } from "./state.js";

/**
 * Rename dialog. `value` is the full current name; the part before `selectEnd` is preselected (so a
 * ".md" extension stays out of the selection). `submit(name)` may throw: the message is shown in the
 * dialog and it stays open. Enter applies, Esc cancels.
 */
export function openRename({ title, value, selectEnd = value.length, submit, submitUnchanged = false, label = "Name", confirmLabel }) {
  openModal("rename", { top: true }, (close) => {
    const input = el("input", { id: "ren-input", value, "data-autofocus": "1", autocomplete: "off", spellcheck: "false", "aria-label": "Name" });
    const err = el("div.dlg-err", { role: "alert", hidden: true });
    let busy = false;
    async function apply() {
      if (busy) return;
      const name = input.value.trim();
      if (!name || (name === value && !submitUnchanged)) {
        if (!name) { err.textContent = "The name can't be empty."; err.hidden = false; return; }
        return close();
      }
      busy = true;
      try {
        await submit(name);
        close();
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
        input.focus();
      } finally {
        busy = false;
      }
    }
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });
    input.addEventListener("input", () => { err.hidden = true; });
    queueMicrotask(() => { input.focus(); input.setSelectionRange(0, selectEnd); });
    return el("div.dialog.small", { role: "dialog", "aria-label": title },
      el("h2.dlg-title", {}, title),
      el("label.dlg-label", { for: "ren-input" }, label),
      input,
      err,
      el("div.dlg-actions", {},
        el("button.btn.sm", { onclick: close }, "Cancel"),
        el("button.btn.sm.primary", { id: "ren-save", onclick: apply }, confirmLabel || "Save")));
  });
}

/** Confirm dialog. The confirm button has the focus, so Enter confirms and Esc cancels. */
export function openConfirm({ title, body, confirmLabel, danger = false, run }) {
  openModal("confirm", { top: true }, (close) => {
    const err = el("div.dlg-err", { role: "alert", hidden: true });
    let busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      try {
        await run();
        close();
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
      } finally {
        busy = false;
      }
    };
    return el("div.dialog.small", { role: "alertdialog", "aria-label": title },
      el("h2.dlg-title", {}, body),
      err,
      el("div.dlg-actions", {},
        el("button.btn.sm", { onclick: close }, "Cancel"),
        el("button.btn.sm.primary" + (danger ? ".danger" : ""), { id: "confirm-ok", "data-autofocus": "1", onclick: go }, confirmLabel)));
  });
}

/** Folder picker for "Move to…". `disabled(path)` marks folders that can't be chosen. */
export function openFolderPicker({ title, disabled = () => false, pick }) {
  openModal("move", { top: true }, (close) => {
    let sel = 0;
    let rows = [];
    const input = el("input", { placeholder: "Choose a folder…", "data-autofocus": "1", autocomplete: "off", spellcheck: "false", "aria-label": "Filter folders" });
    const list = el("div.switcher-list", { role: "listbox" });
    const all = [{ path: "", name: "Vault root", depth: 0 }, ...folderList().map(({ node, depth }) => ({ path: node.path, name: node.name, depth: depth + 1 }))];

    function render() {
      const q = input.value.trim().toLowerCase();
      rows = all.filter((r) => !q || r.path.toLowerCase().includes(q) || (r.path === "" && "vault root".includes(q)));
      sel = Math.min(sel, Math.max(0, rows.length - 1));
      if (!rows.length) { list.replaceChildren(el("div.sw-empty", {}, "No matching folders")); return; }
      list.replaceChildren(...rows.map((r, i) => {
        const off = disabled(r.path);
        return el("button.sw-item" + (i === sel ? ".sel" : ""), {
          role: "option", "aria-selected": String(i === sel), "aria-disabled": off ? "true" : null, "data-path": r.path, disabled: off,
          style: q ? null : `padding-left:${12 + r.depth * 14}px`,
          onclick: () => choose(r), onmousemove: () => { if (sel !== i) { sel = i; mark(); } },
        }, el("span.sw-title", {}, el("span", { style: "display:flex", html: icon(r.path === "" ? "vault" : "folder", 14, "fi") }), el("span", {}, q ? r.path || "Vault root" : r.name)));
      }));
    }
    function mark() {
      [...list.children].forEach((c, i) => { c.classList.toggle("sel", i === sel); c.setAttribute("aria-selected", String(i === sel)); });
      const cur = list.children[sel];
      if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
    }
    async function choose(r) {
      if (disabled(r.path)) return;
      try {
        await pick(r.path);
        close();
      } catch (e) {
        list.prepend(el("div.dlg-err.inline", { role: "alert" }, e.message));
      }
    }
    input.addEventListener("input", () => { sel = 0; render(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!rows.length) return;
        sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        mark();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (rows[sel]) choose(rows[sel]);
      }
    });
    render();
    return el("div.dialog.switcher", { role: "dialog", "aria-label": title },
      el("div.switcher-top", {}, input, el("button.esc", { onclick: close, "aria-label": "Close" }, "Esc")),
      list);
  });
}
