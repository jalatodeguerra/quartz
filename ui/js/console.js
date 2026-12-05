// The Colibri console (right panel, "Console" tab): a log, and an input line that evaluates in a session
// which keeps its definitions and values between entries (`let x = 1`, then `x + 1`). The `vault` module is
// imported for you. Runs of a selection (Ctrl+Enter with text selected, in any note) log here too, each in
// a fresh Vm of its own.
import { state, emit, on } from "./state.js";
import { el } from "./dom.js";
import { icon } from "./icons.js";
import { newRunId, startRun, startEval, stopRun, resetSession } from "./code.js";

const HISTORY_KEY = "quartz.consoleHistory";
const MAX_LINES = 2000;
const MAX_HISTORY = 100;

const lines = []; // { kind: "muted" | "in" | "out" | "err" | "result" | "ok" | "note", text }
let current = null; // { id } of the entry or selection run that is going
let history = [];
let histPos = -1; // -1: the line being typed
let draft = "";
let dom = null; // { log, input, run, clear, ... } once the pane exists

try {
  const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  if (Array.isArray(saved)) history = saved.filter((x) => typeof x === "string").slice(-MAX_HISTORY);
} catch (e) { /* no storage */ }

function remember(input) {
  if (history[history.length - 1] !== input) history.push(input);
  history = history.slice(-MAX_HISTORY);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch (e) { /* session only */ }
}

function push(kind, text) {
  // Output arrives in chunks that may end in the middle of a line: join them with the last line of the same kind.
  const last = lines[lines.length - 1];
  if ((kind === "out" || kind === "err") && last && last.kind === kind && last.open) {
    last.text += text;
  } else {
    lines.push({ kind, text, open: false });
  }
  const tail = lines[lines.length - 1];
  tail.open = (kind === "out" || kind === "err") && !text.endsWith("\n");
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
  render();
}

function render() {
  if (!dom) return;
  const log = dom.log;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 24;
  log.replaceChildren(...lines.map((l) => el("div.con-line." + l.kind, {}, l.text.replace(/\n$/, ""))));
  if (!lines.length) log.append(el("div.con-hint", {}, "Type Colibri below: `1 + 2`, `vault.list(\"\")`, `let x = 5`. Up and Down recall earlier entries."));
  if (atBottom) log.scrollTop = log.scrollHeight;
  dom.run.hidden = !!current;
  dom.stop.hidden = !current;
  dom.input.placeholder = current ? "running…" : "vault.list(\"\")";
}

function handlerFor(label) {
  return {
    output: (kind, text) => push(kind === "stderr" ? "err" : kind === "result" ? "result" : "out", kind === "result" ? text + "\n" : text),
    done: (d) => {
      current = null;
      if (!d.ok) push("err", d.error + "\n");
      else if (label) push("ok", `done in ${fmtMs(d.ms)}`);
      render();
      emit("console");
    },
  };
}

export function fmtMs(ms) {
  if (ms >= 1000) return (ms / 1000).toFixed(2) + " s";
  return (ms < 10 ? ms.toFixed(1) : Math.round(ms)) + " ms";
}

/** Makes the console visible: the right panel, the Console tab. */
export function showConsole(focus = true) {
  state.rightOpen = true;
  state.rightTab = "console";
  emit("layout");
  emit("rtab");
  if (focus && dom) setTimeout(() => dom.input.focus(), 0);
}

export function consoleRunning() {
  return !!current;
}

/** Runs `source` (a selection of a note) in a Vm of its own and logs it in the console. */
export function runSource(source, label) {
  showConsole(false);
  if (current) { push("note", "Still running: stop it first."); return; }
  const id = newRunId("sel");
  current = { id };
  const n = source.split("\n").length;
  push("in", `▶ ${label} (${n} line${n === 1 ? "" : "s"})`);
  startRun(id, source, "", handlerFor(true));
  render();
}

/** One console entry: echoed, then evaluated in the session. */
export function evaluate(input) {
  const text = input.replace(/\s+$/, "");
  if (!text.trim() || current) return;
  remember(text);
  histPos = -1;
  const id = newRunId("repl");
  current = { id };
  push("in", "› " + text.split("\n").join("\n  "));
  startEval(id, text, handlerFor(false));
  render();
}

export function stopConsole() {
  if (current) stopRun(current.id);
}

export function clearConsole() {
  lines.length = 0;
  render();
}

/** Forgets the session's definitions and clears the log. */
export function resetConsole() {
  resetSession();
  lines.length = 0;
  push("muted", "Console reset.");
}

/** The lines of the log as text, for the self-test and for copying. */
export function consoleText() {
  return lines.map((l) => l.text).join("\n");
}

export function initConsole(host) {
  const log = el("div.con-log", { role: "log", "aria-label": "Colibri console", "aria-live": "polite", tabindex: "0" });
  const prompt = el("span.con-prompt", { "aria-hidden": "true" }, "›");
  const input = el("input.con-input", {
    id: "console-input", type: "text", spellcheck: "false", autocomplete: "off", autocapitalize: "off",
    "aria-label": "Colibri expression", placeholder: "vault.list(\"\")",
  });
  const run = el("button.ic.ic-28.con-run", { type: "button", "aria-label": "Run", title: "Run (Enter)", html: icon("play", 13), onclick: () => submit() });
  const stop = el("button.ic.ic-28.con-run", { type: "button", "aria-label": "Stop", title: "Stop", html: icon("stop", 12), hidden: true, onclick: () => stopConsole() });
  const clear = el("button.ic.con-clear", { type: "button", id: "console-clear", title: "Clear the console", onclick: () => { clearConsole(); input.focus(); } }, "Clear");
  const reset = el("button.ic.con-clear", { type: "button", id: "console-reset", title: "Forget everything the console defined", onclick: () => resetConsole() }, "Reset");
  dom = { log, input, run, stop };

  function submit() {
    const value = input.value;
    if (!value.trim()) return;
    input.value = "";
    evaluate(value);
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
    else if (e.key === "ArrowUp") {
      if (!history.length) return;
      e.preventDefault();
      if (histPos === -1) { draft = input.value; histPos = history.length; }
      histPos = Math.max(0, histPos - 1);
      input.value = history[histPos];
    } else if (e.key === "ArrowDown") {
      if (histPos === -1) return;
      e.preventDefault();
      histPos += 1;
      if (histPos >= history.length) { histPos = -1; input.value = draft; } else input.value = history[histPos];
    } else if (e.key === "Escape") {
      if (current) { e.preventDefault(); stopConsole(); }
      else input.blur();
    } else if (e.key === "l" && e.ctrlKey) { e.preventDefault(); clearConsole(); }
  });

  host.replaceChildren(
    el("div.con-head", {}, el("span.con-title", {}, "Colibri"), el("span.spacer"), clear, reset),
    log,
    el("div.con-inputrow", {}, prompt, input, run, stop),
    el("div.con-foot", {}, "The `vault` module is there; `import json`, `math`, ... work. No files outside the vault, no network."),
  );
  render();
  on("vault", () => { current = null; histPos = -1; if (!state.vault) { lines.length = 0; } render(); });
}
