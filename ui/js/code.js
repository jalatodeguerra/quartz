// Running Colibri code (protocol: code.run / code.cancel, events code.output / code.done; see protocol.colibri).
// Every run has an id; the owner of the run (a code block's output, the console) hands in a handler that
// receives its output and its end. One backend event stream serves them all.
import { request, onEvent } from "./backend.js";

const handlers = new Map(); // run id -> { output(kind, text), done({ ok, ms, error?, line? }) }
let wired = false;
let counter = 0;

/** A fresh run id with a prefix: "blk" for a block, "sel" for a selection, "repl" for a console entry. */
export function newRunId(prefix) {
  return `${prefix}-${++counter}`;
}

function wire() {
  if (wired) return;
  wired = true;
  onEvent("code.output", (d) => {
    const h = handlers.get(d.id);
    if (h && h.output) h.output(d.kind, d.text);
  });
  onEvent("code.done", (d) => {
    const h = handlers.get(d.id);
    handlers.delete(d.id);
    if (h && h.done) h.done(d);
  });
}

/** Starts `source` as run `id` (a program: its top-level statements, then `fn main()`). Never rejects: a start that fails ends the run with ok: false. */
export async function startRun(id, source, note, handler) {
  wire();
  handlers.set(id, handler);
  try {
    await request("code.run", { id, source, note: note || "" });
  } catch (e) {
    handlers.delete(id);
    if (handler.done) handler.done({ id, ok: false, error: e.message, ms: 0 });
  }
}

/** One entry of the console (a session on the Colibri side that keeps its definitions). */
export async function startEval(id, input, handler) {
  wire();
  handlers.set(id, handler);
  try {
    await request("repl.eval", { id, input });
  } catch (e) {
    handlers.delete(id);
    if (handler.done) handler.done({ id, ok: false, error: e.message, ms: 0 });
  }
}

export function stopRun(id) {
  return request("code.cancel", { id }).catch(() => {});
}

export function resetSession() {
  return request("repl.reset", {}).catch(() => {});
}

/** The first line of `error` that is not a bare decoration, for one-line messages. */
export function firstLine(text) {
  return String(text || "").split("\n").find((l) => l.trim()) || "";
}
