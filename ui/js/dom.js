// Tiny DOM helpers.
import { request } from "./backend.js";

/** el("button.ic.ic-30", { "aria-label": "x", onclick: fn }, child, "text") */
export function el(spec, attrs = {}, ...children) {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag || "div");
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "html") node.innerHTML = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

export function html(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstElementChild;
}

const TOAST_MS = { error: 6000, info: 3500, warn: 9000 };
const TOAST_ICON = { error: '<path d="M6 3v4M6 9v.01"/>', info: '<path d="m2 6 3 3 5-6"/>', warn: '<path d="M6 2.5v4M6 9v.01"/>' };

/** Shows a message bottom right for a few seconds. kind: "error" (default), "info" or "warn". */
export function toast(message, kind = "error") {
  const root = document.getElementById("toasts");
  const node = el("div.toast." + kind, { role: "status" },
    el("span.toast-ic", { html: `<svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${TOAST_ICON[kind] || TOAST_ICON.info}</svg>` }),
    el("span", {}, String(message)));
  root.append(node);
  setTimeout(() => node.remove(), TOAST_MS[kind] || 6000);
}

/** Resolves when predicate() is truthy; rejects after timeoutMs. */
export function waitFor(predicate, what, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    (function poll() {
      let value;
      try { value = predicate(); } catch (e) { value = null; }
      if (value) return resolve(value);
      if (performance.now() - t0 > timeoutMs) return reject(new Error("timed out waiting for " + what));
      setTimeout(poll, 30);
    })();
  });
}

/** Copies text to the clipboard (async API first, then the old execCommand route). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = el("textarea", { style: "position:fixed;left:-9999px;top:0", "aria-hidden": "true" });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (err) { ok = false; }
    ta.remove();
    return ok;
  }
}

/** Opens the OS file manager on a vault-relative entry. */
export async function revealEntry(path) {
  try {
    // Scripts live in a hidden folder: the backend has a call of its own for it.
    if (path.startsWith(".colibri/")) await request("scripts.reveal", {});
    else await request("entry.reveal", { path });
  } catch (e) {
    toast("Could not open the file manager: " + e.message);
  }
}
