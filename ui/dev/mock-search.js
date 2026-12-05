// Search and tags of the mock backend: the same rules as search.colibri and tags.colibri in simple
// JavaScript, recomputed from the mock's files on every question (the mock vault is tiny). Character
// offsets are UTF-16 units here (code points in Colibri); only the page's search.js looks at them.

const MAX_LINES = 5;
const MAX_RESULTS = 200;
const MAX_LINE = 220;

const isMd = (p) => /\.md$/i.test(p);
const noMd = (p) => (isMd(p) ? p.slice(0, -3) : p);
const fileOf = (p) => p.slice(p.lastIndexOf("/") + 1);
const fold = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---- tags ----------------------------------------------------------------------------------------------

const TAG_CHAR = /[\p{L}\p{N}_\/-]/u;

function validTag(t) {
  if (!t || t.startsWith("/") || t.endsWith("/") || t.includes("//")) return false;
  return /[^\p{N}\/]/u.test(t) && [...t].every((c) => TAG_CHAR.test(c));
}

function frontMatterEnd(lines) {
  if (!lines.length || lines[0].trimEnd() !== "---") return -1;
  for (let i = 1; i < lines.length; i++) if (/^(---|\.\.\.)$/.test(lines[i].trimEnd())) return i;
  return -1;
}

function frontTags(lines, end) {
  const out = [];
  const add = (raw) => {
    let t = raw.trim().replace(/["']/g, "").trim();
    if (t.startsWith("#")) t = t.slice(1);
    if (validTag(t)) out.push(t);
  };
  for (let i = 1; i < end; i++) {
    const m = /^(tags?)\s*:(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const rest = m[2].trim();
    if (rest) {
      let v = rest;
      if (v.startsWith("[")) v = v.slice(1).split("]")[0];
      v.replace(/[,\t]/g, " ").split(" ").forEach(add);
      continue;
    }
    for (i++; i < end; i++) {
      const t = lines[i].trim();
      if (t === "") continue;
      if (t === "-" || t.startsWith("- ")) add(t.slice(1)); else { i--; break; }
    }
  }
  return out;
}

/** The tags of a note as written (each once, whatever the case), as tags.parse does. */
export function parseTags(text) {
  const lines = text.split("\n");
  const end = frontMatterEnd(lines);
  const raw = end >= 0 ? frontTags(lines, end) : [];
  let mark = null;
  for (let i = end >= 0 ? end + 1 : 0; i < lines.length; i++) {
    const line = lines[i];
    const f = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark) { if (f && f[1][0] === mark.ch && f[1].length >= mark.len && !f[2].trim()) mark = null; continue; }
    if (f && !(f[1][0] === "`" && f[2].includes("`"))) { mark = { ch: f[1][0], len: f[1].length }; continue; }
    // Not inside `code` or [[wikilinks]]: blank them out first.
    const s = line.replace(/`[^`]*`/g, (m) => " ".repeat(m.length)).replace(/\[\[[^\]]*\]\]/g, (m) => " ".repeat(m.length));
    for (const m of s.matchAll(/#/g)) {
      const before = s.slice(0, m.index);
      const starts = before === "" || /[ \t{\[]$/.test(before) || (before.endsWith("(") && !before.endsWith("]("));
      if (!starts) continue;
      let end2 = m.index + 1;
      while (end2 < s.length && TAG_CHAR.test(s[end2])) end2++;
      let tag = s.slice(m.index + 1, end2);
      const dbl = tag.indexOf("//");
      if (dbl >= 0) tag = tag.slice(0, dbl);
      tag = tag.replace(/\/+$/, "");
      if (validTag(tag)) raw.push(tag);
    }
  }
  const seen = new Set();
  return raw.filter((t) => (seen.has(t.toLowerCase()) ? false : seen.add(t.toLowerCase())));
}

const expand = (tag) => tag.split("/").map((_, i, a) => a.slice(0, i + 1).join("/"));

function counts(files) {
  const names = new Map();
  const n = new Map();
  for (const [p, f] of files) {
    if (!isMd(p) || f.text === null) continue;
    const keys = new Set();
    for (const t of parseTags(f.text)) for (const prefix of expand(t)) {
      const k = prefix.toLowerCase();
      if (!names.has(k)) names.set(k, prefix);
      keys.add(k);
    }
    for (const k of keys) n.set(k, (n.get(k) || 0) + 1);
  }
  return [...n].map(([key, count]) => ({ key, tag: names.get(key), count }));
}

export function tagList(files) {
  return counts(files).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map(({ tag, count }) => ({ tag, count }));
}

function tagRank(key, q) {
  if (key === q) return 0;
  if (key.startsWith(q)) return 1;
  if (key.includes("/" + q)) return 2;
  if (key.includes(q)) return 3;
  let from = 0;
  for (const c of q) {
    const i = key.indexOf(c, from);
    if (i < 0) return -1;
    from = i + 1;
  }
  return 4;
}

export function tagComplete(files, query) {
  const q = (query || "").trim().toLowerCase().replace(/^#/, "");
  const ranked = [];
  for (const t of counts(files)) {
    const r = q ? tagRank(t.key, q) : 1;
    if (r >= 0) ranked.push({ r, ...t });
  }
  ranked.sort((a, b) => a.r - b.r || b.count - a.count || (a.key < b.key ? -1 : 1));
  return ranked.slice(0, 30).map(({ tag, count }) => ({ tag, count }));
}

// ---- the query -----------------------------------------------------------------------------------------

export function parseQuery(q) {
  const out = [];
  const cs = [...q];
  let i = 0;
  while (i < cs.length) {
    if (/\s/.test(cs[i])) { i++; continue; }
    let neg = false;
    if (cs[i] === "-" && i + 1 < cs.length && !/\s/.test(cs[i + 1])) { neg = true; i++; }
    const quoted = cs[i] === '"';
    let token = "";
    let inside = false;
    for (; i < cs.length; i++) {
      if (cs[i] === '"') inside = !inside;
      else if (/\s/.test(cs[i]) && !inside) break;
      else token += cs[i];
    }
    if (!token) continue;
    let kind = "word";
    let text = token;
    const m = !quoted && /^([^:]+):(.+)$/s.exec(token);
    if (m && ["path", "file", "tag"].includes(m[1].toLowerCase())) {
      kind = m[1].toLowerCase();
      text = m[2];
      if (kind === "tag") text = text.replace(/^#/, "");
    }
    if (text) out.push({ kind, text, neg });
  }
  return out;
}

function lineValue(orig, spans, number) {
  const trimmed = orig.trimEnd();
  const lead = trimmed.length - trimmed.trimStart().length;
  let text = trimmed.slice(lead);
  let ranges = spans.map(([a, b]) => [a - lead, b - lead]).filter(([a, b]) => b > 0 && a >= 0);
  if (text.length > MAX_LINE && ranges.length) {
    const from = Math.max(0, ranges[0][0] - 60);
    const to = Math.min(text.length, from + MAX_LINE - 20);
    const shift = from - (from > 0 ? 1 : 0);
    ranges = ranges.filter(([a, b]) => a >= from && b <= to).map(([a, b]) => [a - shift, b - shift]);
    text = (from > 0 ? "…" : "") + text.slice(from, to) + (to < text.length ? "…" : "");
  } else if (text.length > MAX_LINE) {
    text = text.slice(0, MAX_LINE - 20) + "…";
  }
  return { line: number, text, ranges };
}

export function query(files, q, { case: matchCase = false, word = false, limit = 0 } = {}) {
  const t0 = performance.now();
  const cap = limit <= 0 || limit > MAX_RESULTS ? MAX_RESULTS : limit;
  const words = [];
  const filters = [];
  for (const t of parseQuery(q)) {
    if (t.kind === "word") words.push({ text: matchCase ? t.text : fold(t.text), neg: t.neg });
    else filters.push({ kind: t.kind, text: t.kind === "tag" ? t.text.toLowerCase() : fold(t.text), neg: t.neg });
  }
  const positive = words.filter((w) => !w.neg);
  const re = (w) => new RegExp(word ? (/^[\p{L}\p{N}_]/u.test(w.text) ? "(?<![\\p{L}\\p{N}_])" : "") + escapeRe(w.text) + (/[\p{L}\p{N}_]$/u.test(w.text) ? "(?![\\p{L}\\p{N}_])" : "") : escapeRe(w.text), "gu");
  const hits = [];
  if (positive.length || filters.some((f) => !f.neg)) {
    for (const [p, f] of files) {
      if (!isMd(p) || f.text === null) continue;
      const name = noMd(fileOf(p));
      const lpath = fold(noMd(p));
      const lname = fold(name);
      const keys = new Set(parseTags(f.text).flatMap(expand).map((x) => x.toLowerCase()));
      if (!filters.every((fl) => (fl.kind === "path" ? lpath.includes(fl.text) : fl.kind === "file" ? lname.includes(fl.text) : keys.has(fl.text)) !== fl.neg)) continue;
      const hay = matchCase ? f.text : fold(f.text);
      const nm = matchCase ? name : lname;
      let score = 0;
      let count = 0;
      let ok = true;
      for (const w of words) {
        const inName = (word ? nm.search(re(w)) >= 0 : nm.includes(w.text));
        const inBody = (word ? hay.search(re(w)) >= 0 : hay.includes(w.text));
        if (w.neg) { if (inName || inBody) { ok = false; break; } continue; }
        if (!inName && !inBody) { ok = false; break; }
        if (inName) score += 1000;
        if (inBody) count += (hay.match(re(w)) || []).length;
      }
      if (ok) hits.push({ path: p, name, lpath, text: f.text, hay, score: score + Math.min(count, 999) });
    }
  }
  hits.sort((a, b) => b.score - a.score || (a.lpath < b.lpath ? -1 : a.lpath > b.lpath ? 1 : 0));
  const shown = hits.slice(0, cap);
  const all = positive.length ? new RegExp(positive.map((w) => re(w).source).sort((a, b) => b.length - a.length).join("|"), "gu") : null;
  const results = shown.map((h) => {
    const matches = [];
    let total = 0;
    if (all) {
      const orig = h.text.split("\n");
      const hay = h.hay.split("\n");
      orig.forEach((o, i) => {
        const spans = [...(hay.length === orig.length ? hay[i] : fold(o)).matchAll(all)].map((m) => [m.index, m.index + m[0].length]);
        if (!spans.length) return;
        total++;
        if (total <= MAX_LINES) matches.push(lineValue(o, spans, i + 1));
      });
    }
    return { path: h.path, name: h.name, score: h.score, matches, more: Math.max(0, total - matches.length) };
  });
  return { results, total: hits.length, took_ms: Math.round((performance.now() - t0) * 10) / 10 };
}
