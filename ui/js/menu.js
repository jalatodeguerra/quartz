// The shared context menu. One menu at a time; closes on an outside click, Esc, a second right click or
// when an item runs. Keyboard: Up/Down/Home/End move, Enter or Space runs, Esc closes.
//
// openMenu(x, y, items) where items are { label, keys?, danger?, disabled?, run } or { sep: true }. An item with
// `submenu` (a list of items, or a function that returns one) opens a second menu beside it: on hover, a click,
// Right or Enter; Left or Esc goes back. A long submenu scrolls.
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
  const menu = buildMenu(shown, label);
  let sub = null; // the open submenu: { menu, button }
  let hoverTimer = null;

  function buildMenu(list, aria, extra = "") {
    return el("div.menu" + extra, { role: "menu", "aria-label": aria, tabindex: "-1" },
      ...list.map((it) => {
        if (it.sep) return el("div.menu-sep", { role: "separator" });
        if (it.heading) return el("div.menu-heading", { role: "presentation" }, it.heading);
        const b = el("button.mi" + (it.danger ? ".danger" : "") + (it.submenu ? ".has-sub" : ""), {
          role: "menuitem", disabled: it.disabled, title: it.title || null,
          "aria-haspopup": it.submenu ? "menu" : null,
          onclick: () => (it.submenu ? openSub(it, b, true) : choose(it)),
        },
        el("span.mi-label", { style: it.indent ? `padding-left: ${it.indent * 14}px` : null }, it.label),
        it.keys ? el("span.keys", {}, it.keys) : it.submenu ? el("span.keys.mi-arrow", {}, "›") : null);
        b.addEventListener("mouseenter", () => {
          clearTimeout(hoverTimer);
          const inRoot = b.parentElement === menu;
          if (!inRoot) return;
          if (it.submenu && !it.disabled) hoverTimer = setTimeout(() => openSub(it, b, false), 150);
          else if (sub) hoverTimer = setTimeout(closeSub, 200);
        });
        return b;
      }));
  }

  function openSub(it, button, focusFirst) {
    clearTimeout(hoverTimer);
    if (it.disabled) return;
    if (sub && sub.button === button) { if (focusFirst) focusIn(sub.menu, 0); return; }
    closeSub();
    const raw = typeof it.submenu === "function" ? it.submenu() : it.submenu;
    const list = (raw || []).filter((x, i, a) => !(x.sep && (i === 0 || i === a.length - 1 || a[i - 1].sep)));
    const m = buildMenu(list.length ? list : [{ label: "Nothing here", disabled: true }], it.label, ".submenu");
    document.getElementById("app").append(m);
    sub = { menu: m, button };
    button.classList.add("open");
    button.setAttribute("aria-expanded", "true");
    const r = button.getBoundingClientRect();
    const box = m.getBoundingClientRect();
    const right = r.right + 2;
    m.style.left = (right + box.width <= window.innerWidth - 4 ? right : Math.max(4, r.left - box.width - 2)) + "px";
    m.style.top = Math.max(4, Math.min(r.top - 4, window.innerHeight - box.height - 4)) + "px";
    if (focusFirst) focusIn(m, 0);
  }

  function closeSub() {
    clearTimeout(hoverTimer);
    if (!sub) return;
    sub.button.classList.remove("open");
    sub.button.removeAttribute("aria-expanded");
    sub.menu.remove();
    sub = null;
  }

  const buttonsOf = (m) => [...m.querySelectorAll("button.mi:not(:disabled)")];
  function focusIn(m, i) {
    const list = buttonsOf(m);
    if (list.length) list[(i + list.length) % list.length].focus();
  }

  function choose(it) {
    if (it.disabled) return;
    close();
    // Let the focus settle back first so the action (a dialog, an editor command) starts from a sane place.
    Promise.resolve().then(() => it.run && it.run());
  }

  function close() {
    if (!current || current.menu !== menu) return;
    closeSub();
    document.removeEventListener("keydown", onKey, true);
    backdrop.remove();
    menu.remove();
    current = null;
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }

  function onKey(e) {
    const inSub = !!sub && sub.menu.contains(document.activeElement);
    if (e.key === "Escape" || (e.key === "ArrowLeft" && inSub)) {
      e.preventDefault(); e.stopPropagation();
      if (sub) { const b = sub.button; closeSub(); if (inSub) b.focus(); return; }
      close();
      return;
    }
    const list = buttonsOf(inSub ? sub.menu : menu);
    if (!list.length) return;
    const at = list.indexOf(document.activeElement);
    const here = at >= 0 ? list[at] : null;
    if (!inSub && here && here.classList.contains("has-sub") && (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault(); e.stopPropagation(); here.click(); return;
    }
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
    if (!inSub && sub) closeSub();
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
