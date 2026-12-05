// A stand-in for the Colibri runner of the real app (shell/src/runner.rs), for the UI tests in a plain browser.
// It understands just enough: `print("text")` lines (and `{expr}` holes it cannot evaluate stay as written),
// `print(vault.list("").len())`, `panic("message")`, `while true {` (runs until stopped), `wait(0.3)` (a pause),
// `let x = 1` and `x + 1` in the console, and anything else is a compile error on its line.
//
// Events: code.output {id, kind, text} and code.done {id, ok, ms, error?, line?}, like protocol.colibri says.

export function createMockRunner({ emit, listNotes }) {
  const running = new Map(); // id -> { cancelled, timers }
  const session = new Map(); // console: name -> value
  let busy = false; // the console runs one entry at a time (the real one queues)
  const queue = [];

  const strLit = (s) => { const m = /^"((?:[^"\\]|\\.)*)"$/.exec(s.trim()); return m ? m[1].replace(/\\n/g, "\n").replace(/\\"/g, '"') : null; };

  /** Evaluates the argument of a print: a string, `vault.list("").len()`, a number expression, a console variable. */
  /** `{name}` and `{name.len()}` holes of a string literal; `{{` is a literal brace. */
  function interpolate(text, vars) {
    return text.replace(/\{\{|\}\}|\{\s*(\w+)(\.len\(\))?\s*\}/g, (all, name, len) => {
      if (all === "{{") return "{";
      if (all === "}}") return "}";
      if (!vars.has(name)) throw new Error(`unknown name \`${name}\``);
      const v = vars.get(name);
      return len ? String(v.length) : String(v);
    });
  }

  function evalArg(arg, vars) {
    const lit = strLit(arg);
    if (lit !== null) return interpolate(lit, vars);
    if (/^\(?vault\.list\(""\)( or \[\])?\)?\.len\(\)$/.test(arg.trim())) return String(listNotes("").length);
    if (/^vault\.list\(""\)( or \[\])?$/.test(arg.trim())) return "[" + listNotes("").map((p) => JSON.stringify(p)).join(", ") + "]";
    return calc(arg, vars);
  }

  function calc(expr, vars) {
    const e = expr.trim();
    if (!/^[\w\s+\-*/%().]+$/.test(e)) throw new Error("cannot evaluate");
    const names = [...vars.keys()];
    for (const m of e.matchAll(/[A-Za-z_]\w*/g)) if (!vars.has(m[0])) throw new Error(`unknown name \`${m[0]}\``);
    // eslint-disable-next-line no-new-func
    const v = new Function(...names, `return (${e});`)(...names.map((n) => vars.get(n)));
    return String(v);
  }

  function compileError(line, n, text) {
    return { ok: false, line: n, error: `Error: unknown name \`${text.split(/[ (]/)[0]}\`\n   ╭─[ code:${n}:1 ]\n   │\n ${n} │ ${line}\n   │ ┬\n   │ ╰── cannot find it here\n───╯` };
  }

  /** Plans a run: a list of steps [{ delay, out? , end? }]. */
  function plan(source, { repl }) {
    const steps = [];
    const lines = source.split("\n");
    const vars = repl ? session : new Map();
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const t = line.trim();
      const n = i + 1;
      if (!t || t.startsWith("//") || t === "}" || t.startsWith("import ") || t.startsWith("fn ") || t.startsWith("/// ")) continue;
      let m;
      if ((m = /^print\((.*)\)$/.exec(t))) {
        try { steps.push({ out: evalArg(m[1], vars) + "\n" }); } catch (e) { return { steps, fail: compileError(line, n, m[1]) }; }
      } else if ((m = /^panic\((.*)\)$/.exec(t))) {
        return { steps, fail: { ok: false, line: n, error: `panic: ${strLit(m[1]) ?? m[1]}\n  at <script> (code:${n}:1)` } };
      } else if (/^while true\b/.test(t)) {
        steps.push({ forever: true });
        break;
      } else if ((m = /^wait\(([\d.]+)\)$/.exec(t))) {
        steps.push({ delay: Number(m[1]) * 1000 });
      } else if ((m = /^let (mut )?(\w+)\s*(?::\s*[\w\[\], ]+)?=\s*(.*)$/.exec(t))) {
        try {
          const rhs = m[3].trim();
          if (strLit(rhs) !== null) vars.set(m[2], interpolate(strLit(rhs), vars));
          else if (/^vault\.list\(""\)( or \[\])?$/.test(rhs)) vars.set(m[2], listNotes(""));
          else vars.set(m[2], Number(calc(rhs, vars)));
        } catch (e) { return { steps, fail: compileError(line, n, m[3]) }; }
      } else if (repl && lines.length === 1) {
        try { const v = calc(t, vars); steps.push({ result: `= ${v} : ${/^-?\d+$/.test(v) ? "int" : "float"}` }); } catch (e) {
          if (String(e.message).startsWith("unknown name")) return { steps, fail: { ok: false, line: 1, error: `Error: ${e.message}\n ╭─[ <console>:1:1 ]` } };
          return { steps, fail: compileError(line, n, t) };
        }
      } else {
        return { steps, fail: compileError(line, n, t) };
      }
    }
    return { steps, fail: null };
  }

  function start(id, source, repl) {
    const run = { cancelled: false, timers: [] };
    running.set(id, run);
    const t0 = performance.now();
    const { steps, fail } = plan(source, { repl });
    let at = 5;
    const finish = (extra) => {
      running.delete(id);
      emit("code.done", { id, ms: Math.round((performance.now() - t0) * 10) / 10, ...extra });
    };
    const at_ = (ms, fn) => { const t = setTimeout(fn, ms); run.timers.push(t); };
    for (const s of steps) {
      if (s.delay) at += s.delay;
      if (s.out) { const out = s.out; at_(at, () => emit("code.output", { id, kind: "stdout", text: out })); at += 3; }
      if (s.result) { const text = s.result; at_(at, () => emit("code.output", { id, kind: "result", text })); at += 3; }
      if (s.forever) return run; // ends when cancel arrives
    }
    at_(at + 5, () => finish(fail ? fail : { ok: true }));
    return run;
  }

  function stop(id) {
    const run = running.get(id);
    if (!run) return;
    run.timers.forEach(clearTimeout);
    running.delete(id);
    emit("code.done", { id, ok: false, ms: 5, error: "stopped" });
  }

  function pumpQueue() {
    if (busy || !queue.length) return;
    const { id, input } = queue.shift();
    busy = true;
    const run = start(id, input, true);
    // The console continues with the next entry when this one has ended.
    const watch = setInterval(() => { if (!running.has(id)) { clearInterval(watch); busy = false; pumpQueue(); } }, 10);
    return run;
  }

  return {
    run({ id, source }) {
      if (!id) throw new Error("a run needs an id");
      if (running.has(id)) throw new Error(`\`${id}\` is still running`);
      if (typeof source !== "string") throw new Error("missing parameter `source`");
      if ([...running.keys()].filter((k) => !k.startsWith("repl")).length >= 4) throw new Error("4 runs are going already; stop one first");
      start(id, source, false);
      return null;
    },
    cancel({ id }) { stop(id); return null; },
    evalRepl({ id, input }) {
      if (!String(id).startsWith("repl")) throw new Error("a console entry's `id` must start with `repl`");
      running.set(id, { cancelled: false, timers: [] }); // reserved while queued
      queue.push({ id, input });
      running.delete(id);
      pumpQueue();
      return null;
    },
    reset() { session.clear(); return null; },
    isRunning: (id) => running.has(id),
  };
}
