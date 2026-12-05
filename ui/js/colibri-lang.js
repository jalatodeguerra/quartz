// Syntax highlighting for Colibri code blocks: a StreamLanguage (CodeMirror's hand-written tokenizer
// style) that follows editors/vscode/syntaxes/colibri.tmLanguage.json of the Colibri project:
// comments (`//`, `///`, nested `/* */`), strings (plain, triple quoted, raw `r"..."`, `r#"..."#`) with
// `{expression}` holes and `{{` / `}}` escapes, char literals, numbers, `@attributes`, keywords, types
// and function names.
import { StreamLanguage, tags as t } from "../vendor/codemirror.js";

const word = (list) => new Set(list.split(" "));
const CONTROL = word("if else for in while break continue match return defer go");
const OPERATOR_WORDS = word("or and not is as");
const DECLARATION = word("fn let const type struct class enum interface impl import test");
const MODIFIER = word("pub mut own borrow weak extern unsafe");
const CONSTANT = word("true false none");
const BUILTIN = word("some ok err print panic assert assert_eq");
const PRIMITIVE = word("int i8 i16 i32 i64 u8 u16 u32 u64 float f32 f64 bool char str Bytes");

// The state is a stack of open things: strings (`str`) and interpolation holes (`hole`, which counts
// the braces opened inside it), plus the depth of the block comment we are in.
function startState() {
  return { stack: [], block: 0, afterFn: false };
}

function copyState(s) {
  return { stack: s.stack.map((x) => ({ ...x })), block: s.block, afterFn: s.afterFn };
}

/** Reads the rest of a string literal on this line; returns the token name. */
function inString(stream, state, top) {
  if (stream.eol()) return null;
  const closing = top.close;
  if (stream.match(closing)) {
    state.stack.pop();
    return "str";
  }
  if (!top.raw) {
    if (stream.match("{{") || stream.match("}}")) return "esc";
    if (stream.peek() === "\\") {
      stream.next();
      if (stream.match(/^u\{[0-9A-Fa-f]+\}/) || stream.match(/^x[0-9A-Fa-f]{2}/)) return "esc";
      stream.next();
      return "esc";
    }
    if (stream.peek() === "{") {
      stream.next();
      state.stack.push({ kind: "hole", depth: 0 });
      return "hole";
    }
  }
  // Plain text up to the next thing that matters.
  while (!stream.eol()) {
    if (stream.match(closing, false)) break;
    const c = stream.peek();
    if (!top.raw && (c === "\\" || c === "{" || c === "}")) break;
    stream.next();
  }
  return "str";
}

function token(stream, state) {
  if (state.block > 0) {
    while (!stream.eol()) {
      if (stream.match("*/")) { state.block--; break; }
      if (stream.match("/*")) { state.block++; continue; }
      stream.next();
    }
    return "cmt";
  }
  const top = state.stack[state.stack.length - 1];
  if (top && top.kind === "str") return inString(stream, state, top);

  if (stream.eatSpace()) return null;

  if (stream.match("//")) { stream.skipToEnd(); return "cmt"; }
  if (stream.match("/*")) { state.block = 1; return token(stream, state); }

  // Strings: r#"..."#, r"""...""", r"...", """...""", "..."
  let m;
  if ((m = stream.match(/^r(#+)"/))) { state.stack.push({ kind: "str", raw: true, close: '"' + m[1] }); return "str"; }
  if (stream.match('r"""')) { state.stack.push({ kind: "str", raw: true, close: '"""' }); return "str"; }
  if (stream.match('r"')) { state.stack.push({ kind: "str", raw: true, close: '"' }); return "str"; }
  if (stream.match('"""')) { state.stack.push({ kind: "str", raw: false, close: '"""' }); return "str"; }
  if (stream.match('"')) { state.stack.push({ kind: "str", raw: false, close: '"' }); return "str"; }
  if (stream.match(/^'(\\(u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{2}|.)|[^'\\])'/)) return "str";

  // Braces matter inside an interpolation hole: the matching `}` ends it.
  if (top && top.kind === "hole") {
    if (stream.peek() === "{") { stream.next(); top.depth++; return "punct"; }
    if (stream.peek() === "}") {
      stream.next();
      if (top.depth === 0) { state.stack.pop(); return "hole"; }
      top.depth--;
      return "punct";
    }
  }

  if (stream.match(/^@[A-Za-z_][A-Za-z0-9_.]*/)) return "attr";
  if (stream.match(/^0[xX][0-9A-Fa-f_]+/) || stream.match(/^0[bB][01_]+/)) return "num";
  if (stream.match(/^[0-9][0-9_]*(\.[0-9][0-9_]*([eE][+-]?[0-9_]+)?|[eE][+-]?[0-9_]+)(?![.\w])/)) return "num";
  if (stream.match(/^[0-9][0-9_]*/)) return "num";

  if ((m = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/))) {
    const w = m[0];
    const wasFn = state.afterFn;
    state.afterFn = false;
    if (w === "fn") { state.afterFn = true; return "decl"; }
    if (wasFn) return "fn";
    if (CONTROL.has(w)) return "ctrl";
    if (OPERATOR_WORDS.has(w)) return "opword";
    if (DECLARATION.has(w)) return "decl";
    if (MODIFIER.has(w)) return "mod";
    if (w === "self") return "self";
    if (CONSTANT.has(w)) return "atom";
    if (BUILTIN.has(w)) return "builtin";
    if (PRIMITIVE.has(w)) return "prim";
    if (/^[A-Z]/.test(w)) return "type";
    if (stream.match(/^\s*\(/, false)) return "call";
    return "var";
  }
  stream.next();
  return "op";
}

// Our token names -> highlight tags. The colours live in css (the --syn-* variables).
const tokenTable = {
  cmt: t.comment,
  str: t.string,
  esc: t.escape,
  hole: t.special(t.brace),
  punct: t.punctuation,
  attr: t.annotation,
  num: t.number,
  ctrl: t.controlKeyword,
  opword: t.operatorKeyword,
  decl: t.definitionKeyword,
  mod: t.modifier,
  self: t.self,
  atom: t.atom,
  builtin: t.standard(t.function(t.variableName)),
  prim: t.standard(t.typeName),
  type: t.typeName,
  fn: t.definition(t.function(t.variableName)),
  call: t.function(t.variableName),
  var: t.variableName,
  op: t.operator,
};

export const colibriLanguage = StreamLanguage.define({
  name: "colibri",
  startState,
  copyState,
  token,
  tokenTable,
  languageData: { commentTokens: { line: "//", block: { open: "/*", close: "*/" } }, closeBrackets: { brackets: ["(", "[", "{", '"'] } },
});
