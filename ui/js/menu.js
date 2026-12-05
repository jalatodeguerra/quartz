// The shared context menu. One menu at a time; closes on an outside click, Esc, a second right click or
// when an item runs. Keyboard: Up/Down/Home/End move, Enter or Space runs, Esc closes.
//
// openMenu(x, y, items) where items are { label, keys?, danger?, disabled?, run } or { sep: true }.
import { el } from "./dom.js";

let current = null;

export function isMenuOpen() {
  return current !== null;
}

export function closeMenu() {
  if (current) current.close();
}

export function openMenu(x, y, items, { label = "Context menu" } = {}) {
  closeMenu();
  const previousFocus = document.activeElement;
  const shown = items.filter((it, i, a) => !(it.sep && (i === 0 || i === a.length - 1 || a[i - 1].sep)));

  const backdrop = el("div.menu-backdrop");
  const menu = el("div.menu", { role: "menu", "aria-label": label, tabindex: "-1" },
    ...shown.map((it) => it.sep
      ? el("div.menu-sep", { role: "separator" })
      : el("button.mi" + (it.danger ? ".danger" : ""), { role: "menuitem", disabled: it.disabled, onclick: () => choose(it) },
        el("span", {}, it.label), it.keys ? el("span.keys", {}, it.keys) : null)));
  const buttons = () => [...menu.querySelectorAll("button.mi:not(:disabled)")];

  function choose(it) {
    if (it.disabled) return;
    close();
    // Let the focus settle back first so the action (a dialog, an editor command) starts from a sane place.
    Promise.resolve().then(() => it.run && it.run());
  }

  function close() {
    if (!current || current.menu !== menu) return;
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    menu.remove();
    current = null;
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }

  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    const list = buttons();
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    let next = null;
    if (e.key === "ArrowDown") next = list[(at + 1) % list.length];
    else if (e.key === "ArrowUp") next = list[(at - 1 + list.length) % list.length];
    else if (e.key === "Home") next = list[0];
    else if (e.key === "End") next = list[list.length - 1];
    else if (e.key === "Tab") { e.preventDefault(); e.stopPropagation(); return; }
    else if ((e.key === "Enter" || e.key === " ") && at >= 0) { e.preventDefault(); e.stopPropagation(); list[at].click(); return; }
    else return;
    e.preventDefault();
    e.stopPropagation();
    next.focus();
  }

  backdrop.addEventListener("mousedown", (e) => { e.preventDefault(); close(); });
  backdrop.addEventListener("contextmenu", (e) => { e.preventDefault(); close(); });
  document.addEventListener("keydown", onKey, true);
  const app = document.getElementById("app");
  app.append(backdrop, menu);
  current = { menu, close };

  // Keep it inside the window.
  const box = menu.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(x, window.innerWidth - box.width - 4)) + "px";
  menu.style.top = Math.max(4, Math.min(y, window.innerHeight - box.height - 4)) + "px";
  menu.focus({ preventScroll: true });
  return close;
}

/** Opens the menu where a contextmenu event happened. */
export function menuAt(e, items, opts) {
  e.preventDefault();
  e.stopPropagation();
  return openMenu(e.clientX, e.clientY, items, opts);
}
