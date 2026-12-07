// The databases of the mock backend: a JavaScript version of frontmatter.colibri and base.colibri (the same file
// format, the same conditions and sorting), so the page can be developed and tested in a plain browser.

const BUILTINS = ["file.name", "file.folder", "file.path", "file.mtime", "file.tags"];
const MAX_ROWS = 5000;

// ---- front matter ----------------------------------------------------------------------------------

const isIntText = (s) => /^[-+]?(0|[1-9][0-9]{0,14})$/.test(s);
const isFloatText = (s) => /^[-+]?[0-9]{1,15}(\.[0-9]{1,15})?([eE][-+]?[0-9]+)?$/.test(s) && /[.eE]/.test(s);

function unquote(raw) {
  const q = raw[0];
  let out = "";
  for (let i = 1; i < raw.length; i++) {
    const c = raw[i];
    if (q === '"' && c === "\\") {
      try { out += JSON.parse('"' + raw.slice(i, i + 2) + '"'); } catch (e) { out += raw[i + 1]; }
      i++;
    } else if (c === q) {
      if (q === "'" && raw[i + 1] === "'") { out += "'"; i++; continue; }
      return [out, i + 1];
    } else out += c;
  }
  return null;
}

function splitItems(inner) {
  const out = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (quote) {
      cur += c;
      if (c === "\\" && quote === '"') cur += inner[++i] ?? "";
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") { quote = c; cur += c; }
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  if (cur.trim() || out.length) out.push(cur);
  return out;
}

export function scalar(raw) {
  const t = raw.trim();
  if (t === "" || t === "~" || /^(null|Null|NULL)$/.test(t)) return null;
  if (t[0] === '"' || t[0] === "'") { const u = unquote(t); if (u) return u[0]; }
  const p = t.replace(/(^|\s)#.*$/, "").trim();
  if (/^(true|True|TRUE)$/.test(p)) return true;
  if (/^(false|False|FALSE)$/.test(p)) return false;
  if (isIntText(p)) return Number(p);
  if (isFloatText(p)) return Number(p);
  return p;
}

function inlineValue(raw) {
  const t = raw.trim();
  if (t[0] === "[") {
    let quote = "";
    for (let i = 1; i < t.length; i++) {
      const c = t[i];
      if (quote) { if (c === "\\" && quote === '"') i++; else if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === "]") return [splitItems(t.slice(1, i)).map(scalar), "inline"];
    }
    return [t, "opaque"];
  }
  if (t[0] === "{") return [t, "opaque"];
  return [scalar(t), "scalar"];
}

const isBlank = (l) => l.trim() === "";
const isIndented = (l) => /^[ \t]/.test(l);
const isItem = (l) => /^-([ \t]|\s*$)/.test(l.trimEnd());

function splitKey(line) {
  if (!line || isIndented(line) || line[0] === "#" || isItem(line)) return null;
  if (line[0] === '"' || line[0] === "'") {
    const u = unquote(line);
    if (!u) return null;
    const rest = line.slice(u[1]).trimStart();
    return rest[0] === ":" ? [u[0], rest.slice(1)] : null;
  }
  const m = /^(.*?):(?=[ \t\r]|$)(.*)$/.exec(line);
  if (!m || !m[1].trim()) return null;
  return [m[1].trim(), m[2]];
}

export function entries(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const kv = splitKey(lines[i]);
    if (!kv) { i++; continue; }
    const [key, rest] = kv;
    const first = i;
    let last = i;
    for (let j = i + 1; j < lines.length; j++) {
      if (isBlank(lines[j])) continue;
      if (isIndented(lines[j]) || isItem(lines[j])) last = j; else break;
    }
    const inline = rest.trim();
    let value = null;
    let style = "scalar";
    if (inline && inline[0] !== "#") {
      if (inline[0] === "|" || inline[0] === ">") { value = lines.slice(first + 1, last + 1).map((l) => l.trim()).join("\n").trim(); style = "text"; }
      else [value, style] = inlineValue(inline);
    } else if (last > first) {
      const body = lines.slice(first + 1, last + 1);
      if (body.every((l) => isBlank(l) || isItem(l.trimStart()))) {
        value = body.filter((l) => !isBlank(l)).map((l) => scalar(l.trim().slice(1)));
        style = "block";
      } else { value = body.map((l) => l.trimEnd()).join("\n"); style = "opaque"; }
    }
    out.push({ key, value, style, first, last });
    i = last + 1;
  }
  return out;
}

/** The lines between the two --- lines, or null. */
function block(text) {
  if (!text.startsWith("---")) return null;
  const lines = text.split("\n");
  if (lines[0].trimEnd() !== "---") return null;
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trimEnd();
    if (t === "---" || t === "...") return { lines: lines.slice(1, i), close: i };
  }
  return null;
}

export function parse(text) {
  const out = {};
  const b = block(text);
  if (!b) return out;
  for (const e of entries(b.lines)) out[e.key] = e.value;
  return out;
}

function lookup(fields, key) {
  if (key in fields) return fields[key];
  const lower = key.toLowerCase();
  for (const k of Object.keys(fields)) if (k.toLowerCase() === lower) return fields[k];
  return undefined;
}

function needsQuote(s, inList) {
  if (s === "" || s !== s.trim()) return true;
  if ("[]{},#&*!|>'\"%@`".includes(s[0])) return true;
  if ("-?:".includes(s[0]) && (s.length === 1 || s[1] === " ")) return true;
  if (/: | #|:$|[\n\r\t]/.test(s)) return true;
  if (inList && /[,\[\]{}]/.test(s)) return true;
  return scalar(s) !== s;
}

const textOf = (s, inList) => (needsQuote(s, inList) ? JSON.stringify(s) : s);

function scalarText(v, inList) {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  return textOf(String(v), inList);
}

function formatLines(key, value, blockList) {
  const plain = key !== "" && !"[]{},#&*!|>'\"%@`:?-".includes(key[0]) && !key.includes(": ") && key === key.trim();
  const k = plain ? key : JSON.stringify(key);
  if (Array.isArray(value)) {
    if (!value.length) return [k + ": []"];
    if (blockList) return [k + ":", ...value.map((it) => "  - " + scalarText(it, false))];
    return [k + ": [" + value.map((it) => scalarText(it, true)).join(", ") + "]"];
  }
  const t = scalarText(value, false);
  return [t === "" ? k + ":" : k + ": " + t];
}

function checkKey(key) {
  const k = String(key).trim();
  if (!k) throw new Error("the field name is empty");
  if (/[\n\r:]/.test(k)) throw new Error("the field name must be one line without `:`");
  if ("#-[]{},&*!|>'\"%@`?".includes(k[0])) throw new Error(`the field name \`${k}\` cannot start with \`${k[0]}\``);
  return k;
}

function findEntry(es, key) {
  return es.find((e) => e.key === key) || es.find((e) => e.key.toLowerCase() === key.toLowerCase());
}

export function setField(text, key, value) {
  const k = checkKey(key);
  const eol = text.includes("\r\n") ? "\r" : "";
  const lines = text.split("\n");
  const b = block(text);
  if (!b) return ["---" + eol, ...formatLines(k, value, false).map((l) => l + eol), "---" + eol].join("\n") + "\n" + text;
  const e = findEntry(entries(b.lines), k);
  if (e) {
    const fresh = formatLines(e.key, value, e.style === "block").map((l) => l + eol);
    lines.splice(e.first + 1, e.last - e.first + 1, ...fresh);
    return lines.join("\n");
  }
  let at = b.close;
  while (at > 1 && isBlank(lines[at - 1])) at--;
  lines.splice(at, 0, ...formatLines(k, value, false).map((l) => l + eol));
  return lines.join("\n");
}

export function removeField(text, key) {
  const k = checkKey(key);
  const b = block(text);
  if (!b) return text;
  const e = findEntry(entries(b.lines), k);
  if (!e) return text;
  const lines = text.split("\n");
  lines.splice(e.first + 1, e.last - e.first + 1);
  const close = b.close - (e.last - e.first + 1);
  if (lines.slice(1, close).every(isBlank)) return lines.slice(close + 1).join("\n");
  return lines.join("\n");
}

// ---- the view -----------------------------------------------------------------------------------------

const strList = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()).filter((s, i, a) => a.indexOf(s) === i) : []);

function sortOf(item) {
  if (typeof item === "string") {
    const t = item.trim();
    if (!t) return null;
    if (t.startsWith("-")) return { key: t.slice(1).trim(), desc: true };
    if (/ desc$/i.test(t)) return { key: t.slice(0, -5).trim(), desc: true };
    if (/ asc$/i.test(t)) return { key: t.slice(0, -4).trim(), desc: false };
    return { key: t, desc: false };
  }
  if (!item || typeof item.key !== "string" || !item.key.trim()) return null;
  return { key: item.key.trim(), desc: String(item.dir || "asc").toLowerCase() === "desc" };
}

/** Reads the text of a .base file (the same rules as base.parse_view). */
export function parseView(text, name, folder) {
  let doc;
  if (!text.trim()) return { name, folder, tag: "", filters: [], columns: ["file.name"], sort: [], widths: {}, views: [], active_view: "" };
  try { doc = JSON.parse(text); } catch (e) { throw new Error("not a database file: " + e.message); }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("a database file holds a JSON object");
  return viewOf(doc, name);
}

export function viewOf(doc, name = "") {
  const v = { name: typeof doc.name === "string" && doc.name ? doc.name : name, folder: String(doc.folder || "").trim().replace(/^\//, "").replace(/\/+$/, ""), tag: String(doc.tag || "").trim().replace(/^#/, "") };
  v.filters = strList(doc.filters);
  const cols = strList(doc.columns);
  v.columns = cols.length ? cols : ["file.name"];
  v.sort = sortsOf(doc);
  v.widths = widthsOf(doc);
  v.views = [];
  for (const item of Array.isArray(doc.views) ? doc.views : []) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const kind = String(item.type || "").toLowerCase() === "board" ? "board" : "table";
    const c = strList(item.columns);
    v.views.push({
      name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : kind === "board" ? "Board" : "Table",
      type: kind, columns: c.length ? c : ["file.name"], sort: sortsOf(item), widths: widthsOf(item),
      group_by: String(item.group_by || "").trim(), card_fields: strList(item.card_fields), columns_order: strList(item.columns_order),
    });
  }
  v.active_view = String(doc.active_view || "").trim();
  if (v.views.length && !v.views.some((t) => t.name === v.active_view)) v.active_view = v.views[0].name;
  return v;
}

const sortsOf = (doc) => (Array.isArray(doc.sort) ? doc.sort : []).map(sortOf).filter(Boolean);
function widthsOf(doc) {
  const out = {};
  for (const [k, n] of Object.entries(doc.widths || {})) if (Number.isInteger(n) && n >= 30 && n <= 2000) out[k] = n;
  return out;
}
const sortValue = (sort) => sort.map((s) => ({ key: s.key, dir: s.desc ? "desc" : "asc" }));

function tabValue(t) {
  const m = { name: t.name, type: t.type };
  if (t.type === "board") {
    m.group_by = t.group_by;
    m.card_fields = t.card_fields;
    if (t.columns_order.length) m.columns_order = t.columns_order;
    if (t.sort.length) m.sort = sortValue(t.sort);
  } else {
    m.columns = t.columns;
    m.sort = sortValue(t.sort);
    if (Object.keys(t.widths).length) m.widths = t.widths;
  }
  return m;
}

/** The view as the page sees it (and the file holds it). */
export function viewValue(v) {
  const m = {};
  if (v.name) m.name = v.name;
  m.folder = v.folder;
  if (v.tag) m.tag = v.tag;
  m.filters = v.filters;
  if (!v.views || !v.views.length) {
    m.columns = v.columns;
    m.sort = sortValue(v.sort);
    if (Object.keys(v.widths).length) m.widths = v.widths;
  } else {
    m.views = v.views.map(tabValue);
    m.active_view = v.active_view;
  }
  return m;
}

export const encodeView = (v) => JSON.stringify(viewValue(v), null, 2) + "\n";

// ---- conditions -----------------------------------------------------------------------------------------

export function parseFilter(text) {
  const t = text.trim();
  let m = /^(.+?)\s+(exists|missing)$/.exec(t);
  if (m) return { key: m[1].trim(), op: m[2], value: "" };
  m = /^(.+?)\s+contains\s+(.+)$/i.exec(t);
  if (m) return { key: m[1].trim(), op: "contains", value: unq(m[2].trim()) };
  const ops = ["!=", ">=", "<=", "=", "<", ">"];
  let best = -1;
  let bestOp = "";
  for (const op of ops) {
    const i = t.indexOf(op);
    if (i < 0) continue;
    if (best < 0 || i < best || (i === best && op.length > bestOp.length)) { best = i; bestOp = op; }
  }
  if (best <= 0) return null;
  return { key: t.slice(0, best).trim(), op: bestOp, value: unq(t.slice(best + bestOp.length).trim()) };
}

function unq(s) {
  return s.length >= 2 && ((s[0] === '"' && s.endsWith('"')) || (s[0] === "'" && s.endsWith("'"))) ? s.slice(1, -1) : s;
}

const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const folderOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

function valueOf(r, key) {
  if (key === "file.name") return r.name;
  if (key === "file.folder") return r.folder;
  if (key === "file.path") return r.path;
  if (key === "file.mtime") return r.mtime;
  if (key === "file.tags") return r.tags;
  const v = lookup(r.fields, key);
  return v === null || v === undefined ? undefined : v;
}

const asNumber = (v) => (typeof v === "number" ? v : null);
const textNumber = (s) => (/^[-+]?[0-9.eE+-]+$/.test(s.trim()) && s.trim() !== "" && !Number.isNaN(Number(s)) ? Number(s) : null);
const show = (v) => (typeof v === "string" ? v : String(v));

function cmpScalar(v, want) {
  if (typeof v === "boolean") {
    const w = want.trim().toLowerCase();
    if (w !== "true" && w !== "false") return 2;
    return v === (w === "true") ? 0 : 1;
  }
  const a = asNumber(v);
  const b = textNumber(want);
  if (a !== null && b !== null) return Math.sign(a - b);
  const x = show(v).toLowerCase();
  const y = want.trim().toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
}

function holdsScalar(op, v, want) {
  if (op === "contains") return show(v).toLowerCase().includes(want.toLowerCase());
  const c = cmpScalar(v, want);
  if (c === 2) return op === "!=";
  return { "=": c === 0, "!=": c !== 0, "<": c < 0, "<=": c <= 0, ">": c > 0, ">=": c >= 0 }[op];
}

function holds(f, r) {
  const got = valueOf(r, f.key);
  if (f.op === "exists") return got !== undefined;
  if (f.op === "missing") return got === undefined;
  if (got === undefined) return f.op === "!=";
  if (Array.isArray(got)) {
    if (f.op === "!=") return !got.some((it) => holdsScalar("=", it, f.value));
    return got.some((it) => holdsScalar(f.op, it, f.value));
  }
  return holdsScalar(f.op, got, f.value);
}

// ---- sorting and the query ----------------------------------------------------------------------------------

const rank = (v) => (v === undefined ? 3 : typeof v === "number" ? 0 : typeof v === "boolean" ? 1 : 2);
const sortText = (v) => (Array.isArray(v) ? v.map(show).join(", ") : show(v)).toLowerCase();

function compareRows(a, b, s) {
  const va = valueOf(a, s.key);
  const vb = valueOf(b, s.key);
  const ra = rank(va);
  const rb = rank(vb);
  if (ra === 3 || rb === 3) return ra === rb ? 0 : ra === 3 ? 1 : -1;
  let c;
  if (ra !== rb) c = ra - rb;
  else if (ra === 0) c = Math.sign(va - vb);
  else if (ra === 1) c = Number(va) - Number(vb);
  else { const x = sortText(va); const y = sortText(vb); c = x < y ? -1 : x > y ? 1 : 0; }
  return s.desc ? -c : c;
}

const inFolder = (p, folder) => folder === "" || p.startsWith(folder + "/");

/** `files` is the mock's disk (path -> {text, mtime}); `tagsOf(path, text)` the tag keys of a note (lower case). */
export function query(files, view, tagKeysOf) {
  const problems = [];
  const filters = [];
  for (const t of view.filters) {
    const f = parseFilter(t);
    if (f) filters.push(f); else problems.push("not a condition: " + t);
  }
  const tag = view.tag.toLowerCase();
  let rows = [];
  for (const [p, f] of files) {
    if (!/\.md$/i.test(p) || f.text === null || p.split("/").some((x) => x.startsWith("."))) continue;
    if (!inFolder(p, view.folder)) continue;
    const keys = tagKeysOf(p, f.text);
    if (tag && !keys.includes(tag)) continue;
    rows.push({ path: p, name: baseName(p).replace(/\.md$/i, ""), folder: folderOf(p), fields: parse(f.text), tags: keys.written, mtime: f.mtime });
  }
  rows = rows.filter((r) => filters.every((f) => holds(f, r)));
  const counts = new Map();
  for (const r of rows) for (const k of Object.keys(r.fields)) counts.set(k, (counts.get(k) || 0) + 1);
  const keys = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  rows.sort((a, b) => {
    for (const s of view.sort) { const c = compareRows(a, b, s); if (c) return c; }
    return a.path.toLowerCase() < b.path.toLowerCase() ? -1 : a.path.toLowerCase() > b.path.toLowerCase() ? 1 : 0;
  });
  const out = rows.slice(0, MAX_ROWS).map((r) => {
    const values = {};
    for (const c of view.columns) { const x = valueOf(r, c); if (x !== undefined) values[c] = x; }
    return { path: r.path, name: r.name, folder: r.folder, mtime: r.mtime, values };
  });
  return { columns: view.columns, rows: out, keys, total: rows.length, truncated: rows.length > MAX_ROWS, problems };
}

export function defaultColumns(files, folder) {
  const counts = new Map();
  for (const [p, f] of files) {
    if (!/\.md$/i.test(p) || f.text === null || !inFolder(p, folder) || p.split("/").some((x) => x.startsWith("."))) continue;
    for (const k of Object.keys(parse(f.text))) counts.set(k, (counts.get(k) || 0) + 1);
  }
  const keys = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return ["file.name", ...keys.slice(0, 5)];
}

export function newRowText(view, fields = {}) {
  let text = "";
  const seen = [];
  for (const [k, value] of Object.entries(fields || {})) {
    if (k.startsWith("file.") || !k.trim()) continue;
    seen.push(k.toLowerCase());
    text = setField(text, k, value);
  }
  for (const t of view.filters) {
    const f = parseFilter(t);
    if (!f || f.op !== "=" || f.key.startsWith("file.") || seen.includes(f.key.toLowerCase())) continue;
    seen.push(f.key.toLowerCase());
    text = setField(text, f.key, scalar(f.value));
  }
  if (view.tag && !seen.includes("tags")) text = setField(text, "tags", [view.tag]);
  return text;
}

export { BUILTINS };
