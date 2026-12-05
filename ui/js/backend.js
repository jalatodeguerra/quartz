// Page <-> Colibri bridge.
//
// Protocol (see protocol.colibri on the Colibri side):
//   page -> Colibri   window.ipc.postMessage('{"id":7,"method":"vault.open","params":{...}}')
//   Colibri -> page   window.quartz.receive('{"id":7,"ok":<result>}')  or  '{"id":7,"error":"message"}'
//                     window.quartz.receive('{"event":"name","data":{...}}')   (unsolicited)
// The first request on page load is app.ready (id 0). Paths in note/folder params are vault-relative
// with "/" separators; vault paths (vault.open, recent.remove) are absolute.
//
// Without window.ipc (a plain browser during development) dev/mock-backend.js is loaded instead. It is
// only ever imported on that path, so the real app never loads it.

let transport = null;
// Maps a vault-relative path to a URL the page can load (images in notes). The real app serves the
// vault through its `quartz` protocol under /vault/; the mock backend replaces this.
let vaultUrlFn = (rel) => new URL("vault/" + rel.split("/").map(encodeURIComponent).join("/"), document.baseURI).href;
let nextId = 0;
const pending = new Map();
const listeners = new Map();

function receive(text) {
  const msg = typeof text === "string" ? JSON.parse(text) : text;
  if (msg.event !== undefined) {
    for (const fn of listeners.get(msg.event) || []) fn(msg.data);
    return;
  }
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  if (msg.error !== undefined && msg.error !== null) entry.reject(new Error(String(msg.error)));
  else entry.resolve(msg.ok);
}

export async function init() {
  window.quartz = { receive };
  if (window.ipc && typeof window.ipc.postMessage === "function") {
    transport = (text) => window.ipc.postMessage(text);
  } else {
    const mock = await import("../dev/mock-backend.js");
    transport = mock.createMockBackend(receive);
    if (mock.vaultUrl) vaultUrlFn = mock.vaultUrl;
  }
}

/**
 * URL of a file of the open vault, for <img src>. Built relative to the page's own address (not
 * `location.origin`, which some webviews report as "null" for custom schemes), so it is
 * quartz://localhost/vault/... on Linux and macOS and http://quartz.localhost/vault/... on Windows.
 */
export function vaultUrl(rel) {
  return vaultUrlFn(rel);
}

/** request("vault.open", { path }) -> Promise of the result; rejects with Error(message) on failure. */
export function request(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    try {
      transport(JSON.stringify({ id, method, params }));
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
}

/** Subscribes to a backend event; returns an unsubscribe function. */
export function onEvent(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}
