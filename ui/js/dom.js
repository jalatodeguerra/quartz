// Tiny DOM helpers.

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

/** Shows an error (or notice) bottom right for a few seconds. */
export function toast(message) {
  const root = document.getElementById("toasts");
  const node = el("div.toast", { role: "status" }, String(message));
  root.append(node);
  setTimeout(() => node.remove(), 6000);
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
